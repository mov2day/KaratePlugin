import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Karate flight recorder core. Turns Karate run events into one structured JSON bundle describing every scenario,
 * step, HTTP exchange and (for failed steps) the variables at the failure. It is observational only: a problem while
 * recording never changes the outcome of the run. Karate is reached through reflection, so this compiles with a plain
 * JDK. Secret-looking header values, query parameters, JSON fields, step source and variables are masked before
 * anything is written. Used by {@link KarateRecorderHost} (standalone runs) and {@link KarateRecorderListener}
 * (Karate's own {@code --listener} option).
 */
public class KarateRecorder {
    static final String SCHEMA = "karate-run-bundle/1";
    static final String MASK = "••••••";
    private static final Pattern SECRET_KEY = Pattern.compile(
        "authorization|cookie|token|secret|passw(?:or)?d|api[-_]?key|credential|session|bearer|signature|private[-_]?key",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern SECRET_VALUE = Pattern.compile("^(?:Bearer|Basic)\\s+\\S+$|^eyJ[\\w-]+\\.[\\w-]+\\.[\\w-]+$");
    private static final Pattern INLINE_SECRET = Pattern.compile("(?:Bearer|Basic)\\s+[\\w.~+/=-]{8,}|eyJ[\\w-]+\\.[\\w-]+\\.[\\w-]+");
    private static final Pattern SECRET_ASSIGNMENT = Pattern.compile(
        "((?:authorization|cookie|token|secret|passw(?:or)?d|api[-_]?key|credential|signature|private[-_]?key)[\"']?\\s*[:=]\\s*)([\"'])(.*?)\\2",
        Pattern.CASE_INSENSITIVE);
    private static final Set<String> HIDDEN_VARS = Set.of(
        "fn", "karate", "read", "responseBytes", "responseCookies", "responseType", "requestTimeStamp", "responseDelay");
    private static final int MAX_STEPS_PER_SCENARIO = 2000;
    private static final int MAX_EXCHANGES_PER_STEP = 50;
    private static final int VARIABLE_CHAR_BUDGET = 64 * 1024;
    private static final int VARIABLE_STRING_LIMIT = 4096;
    private static final int MAX_VARIABLES = 200;
    private static final int MAX_ERROR_CHARS = 8 * 1024;
    private static final int MAX_REMEMBERED_SECRETS = 500;
    private static final int MIN_REMEMBERED_SECRET = 6;
    /** Body text kept for a whole run, so recording a very large suite cannot exhaust Karate's memory. */
    private static final long MAX_TOTAL_BODY_CHARS = 48L * 1024 * 1024;
    private static final java.util.concurrent.atomic.AtomicLong BODY_CHARS = new java.util.concurrent.atomic.AtomicLong();
    private static volatile boolean bodiesOmitted;
    private static final Pattern NUMERIC_SECRET = Pattern.compile(
        "((?:authorization|token|secret|passw(?:or)?d|api[-_]?key|credential|signature)[\\\"']?(?:\\])?\\s*(?::|[!<>=]=?=?)\\s*)-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern SECRET_ELEMENT = Pattern.compile(
        "<((?:[\\w-]+:)?[\\w.-]*(?:authorization|cookie|token|secret|passw(?:or)?d|api[-_]?key|credential|signature|private[-_]?key)[\\w.-]*)(\\s[^<>]*)?>(<!\\[CDATA\\[[\\s\\S]*?\\]\\]>|[^<]+)</\\1>",
        Pattern.CASE_INSENSITIVE);
    /** Fields that describe the recording itself; remembered secret values are never replaced inside them. */
    private static final Set<String> STRUCTURAL = Set.of(
        "schema", "id", "parent", "status", "file", "location", "method", "bodyState", "contentType", "karateVersion", "keyword", "env");
    /** Values seen under secret-looking names. They are scrubbed from the whole bundle, including error messages that repeat them. */
    private static final Set<String> SEEN_SECRETS = java.util.concurrent.ConcurrentHashMap.newKeySet();

    private static final Object LOCK = new Object();
    private static final Map<Object, Map<String, Object>> RUNTIMES = new IdentityHashMap<>();
    private static final Map<Object, Map<String, Object>> CURRENT_STEP = new IdentityHashMap<>();
    private static final List<Map<String, Object>> ORDERED = new ArrayList<>();
    private static volatile int maxBody = 64 * 1024;


    // ---- public API -----------------------------------------------------------------------------------------

    static void beginRun() {
        synchronized (LOCK) {
            RUNTIMES.clear();
            CURRENT_STEP.clear();
            ORDERED.clear();
            SEEN_SECRETS.clear();
            BODY_CHARS.set(0);
            bodiesOmitted = false;
            maxBody = 64 * 1024;
        }
    }

    static void configure(int maxBodyChars) {
        maxBody = Math.max(1024, maxBodyChars);
    }

    /** Records one Karate run event. Never throws. */
    static void handle(Object event) {
        try {
            onEvent(event);
        } catch (Throwable t) {
            debug("event", t);
        }
    }

    /**
     * Serializes the bundle while holding the recording lock, so a late event cannot mutate what is being written.
     * Pass null counts to derive them from the recorded top-level scenarios.
     */
    static String bundleJson(long started, long finished, String env, String runError, Integer passed, Integer failed, boolean complete, String karate) {
        Map<String, Object> bundle = new LinkedHashMap<>();
        bundle.put("schema", SCHEMA);
        bundle.put("karateVersion", karate == null ? "" : karate);
        bundle.put("startedAt", started);
        bundle.put("finishedAt", finished);
        bundle.put("env", env == null ? "" : env);
        bundle.put("maxBodyChars", maxBody);
        bundle.put("complete", complete);
        if (runError != null) { bundle.put("runError", runError); }
        synchronized (LOCK) {
            int derivedPassed = 0;
            int derivedFailed = 0;
            for (Map<String, Object> rec : ORDERED) {
                if (Boolean.TRUE.equals(rec.get("called"))) { continue; }
                if ("passed".equals(rec.get("status"))) { derivedPassed++; }
                if ("failed".equals(rec.get("status"))) { derivedFailed++; }
            }
            Map<String, Object> summary = new LinkedHashMap<>();
            summary.put("scenariosPassed", passed != null ? passed : derivedPassed);
            summary.put("scenariosFailed", failed != null ? failed : derivedFailed);
            bundle.put("summary", summary);
            if (bodiesOmitted) { bundle.put("bodiesOmitted", Boolean.TRUE); }
            List<String[]> secrets = secretForms();
            bundle.put("runtimes", secrets.isEmpty() ? ORDERED : scrub(ORDERED, secrets));
            return KarateWorkbenchHost.Json.write(bundle);
        }
    }

    private static void remember(Object value, int depth) {
        if (value instanceof CharSequence) {
            String text = value.toString();
            if (text.length() >= MIN_REMEMBERED_SECRET && !MASK.equals(text) && SEEN_SECRETS.size() < MAX_REMEMBERED_SECRETS) { SEEN_SECRETS.add(text); }
        } else if (depth < 6 && value instanceof Map) {
            for (Object child : ((Map<?, ?>) value).values()) { remember(child, depth + 1); }
        } else if (depth < 6 && value instanceof Iterable) {
            for (Object child : (Iterable<?>) value) { remember(child, depth + 1); }
        }
    }

    /**
     * Replaces remembered secret values wherever they are repeated (error messages, other fields). Only values are
     * touched, never keys or the fields that give the recording its shape.
     */
    private static Object scrub(Object value, List<String[]> secrets) {
        if (value instanceof String) {
            String text = (String) value;
            for (String[] forms : secrets) {
                // Bodies are JSON text, so a secret can also appear in its escaped form.
                if (forms[0].length() < MIN_REMEMBERED_SECRET) {
                    if (text.equals(forms[0])) {return MASK;}
                    // Short values must not destroy keys, path components or ordinary words.
                    if (forms[0].length() > 1) {
                        text = text.replaceAll("(?<![\\p{L}\\p{N}_/])" + Pattern.quote(forms[0])
                            + "(?![\\p{L}\\p{N}_/]|\\\"\\s*:)", MASK);
                    }
                    text = text.replaceAll("\"" + Pattern.quote(forms[1]) + "\"(?=\\s*[,}\\]])", "\"" + MASK + "\"");
                } else {
                    text = text.replace(forms[0], MASK).replace(forms[1], MASK);
                }
            }
            return text;
        }
        if (value instanceof Map) {
            Map<String, Object> out = new LinkedHashMap<>();
            for (Map.Entry<?, ?> e : ((Map<?, ?>) value).entrySet()) {
                String key = String.valueOf(e.getKey());
                Object clean = STRUCTURAL.contains(key) ? e.getValue() : scrub(e.getValue(), secrets);
                if ("body".equals(key) && clean instanceof String body) {
                    // Body echoes include URL and XML text. Do not apply these boundaries to request metadata.
                    for (String[] forms : secrets) {
                        if (forms[0].length() < MIN_REMEMBERED_SECRET) {
                            body = body.replaceAll("(?<![\\p{L}\\p{N}_])" + Pattern.quote(forms[0])
                                + "(?![\\p{L}\\p{N}_]|\\\"\\s*:)", MASK);
                        }
                    }
                    clean = body;
                }
                out.put(key, clean);
            }
            return out;
        }
        if (value instanceof List) {
            List<Object> out = new ArrayList<>();
            for (Object item : (List<?>) value) { out.add(scrub(item, secrets)); }
            return out;
        }
        return value;
    }

    private static List<String[]> secretForms() {
        List<String> secrets = new ArrayList<>(SEEN_SECRETS);
        secrets.sort((a, b) -> b.length() - a.length());
        List<String[]> out = new ArrayList<>();
        for (String secret : secrets) {
            String quoted = KarateWorkbenchHost.Json.write(secret);
            out.add(new String[] {secret, quoted.substring(1, quoted.length() - 1)});
        }
        return out;
    }

    private static String bounded(String text) {
        return text == null || text.length() <= MAX_ERROR_CHARS ? text : text.substring(0, MAX_ERROR_CHARS) + "\n\u2026 (truncated)";
    }

    /** Error text: bounded, with secret-looking assignments and tokens masked. */
    private static String errorText(String text) {
        return text == null ? null : maskStep(bounded(text));
    }

    /** Atomically writes the bundle JSON. */
    static void write(Path target, String json) throws java.io.IOException {
        Path absolute = target.toAbsolutePath();
        Files.createDirectories(absolute.getParent());
        Path tmp = absolute.resolveSibling(absolute.getFileName() + ".tmp");
        Files.write(tmp, json.getBytes(StandardCharsets.UTF_8));
        Files.move(tmp, absolute, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }

    // ---- events ---------------------------------------------------------------------------------------------

    private static void onEvent(Object event) throws Exception {
        String type = String.valueOf(call(event, "getType"));
        synchronized (LOCK) {
            switch (type) {
                case "SCENARIO_ENTER":
                    runtime(call(event, "source"));
                    break;
                case "STEP_ENTER": {
                    Object rt = call(event, "scenarioRuntime");
                    Map<String, Object> rec = runtime(rt);
                    Map<String, Object> step = newStep(call(event, "step"));
                    addStep(rec, step);
                    CURRENT_STEP.put(rt, step);
                    break;
                }
                case "HTTP_EXIT": {
                    Object rt = call(event, "scenarioRuntime");
                    Map<String, Object> rec = runtime(rt);
                    Map<String, Object> step = CURRENT_STEP.get(rt);
                    if (step == null) {
                        step = newStep(null);
                        step.put("text", "(request outside a step)");
                        addStep(rec, step);
                        CURRENT_STEP.put(rt, step);
                    }
                    @SuppressWarnings("unchecked")
                    List<Object> exchanges = (List<Object>) step.get("exchanges");
                    if (exchanges.size() < MAX_EXCHANGES_PER_STEP) {
                        exchanges.add(exchange(call(event, "request"), call(event, "response")));
                    } else {
                        step.put("exchangesTruncated", Boolean.TRUE);
                    }
                    break;
                }
                case "STEP_EXIT": {
                    Object rt = call(event, "scenarioRuntime");
                    Map<String, Object> rec = runtime(rt);
                    Object result = call(event, "result");
                    Map<String, Object> step = CURRENT_STEP.remove(rt);
                    if (step == null) {
                        step = newStep(call(result, "getStep"));
                        if (step.get("text") == null || "".equals(step.get("text"))) {
                            Object synthetic = call(result, "getSyntheticText");
                            step.put("text", synthetic == null ? String.valueOf(call(result, "getHookName")) : synthetic);
                        }
                        addStep(rec, step);
                    }
                    String status = String.valueOf(call(result, "getStatus")).toLowerCase(Locale.ROOT);
                    step.put("status", status);
                    step.put("durationMs", call(result, "getDurationMillis"));
                    if ("failed".equals(status)) {
                        step.put("error", errorText(String.valueOf(call(result, "getErrorMessage"))));
                        step.put("variables", variables(rt));
                    }
                    break;
                }
                case "ERROR": {
                    Object rt = call(event, "scenarioRuntime");
                    if (rt != null) {
                        Throwable t = (Throwable) call(event, "error");
                        runtime(rt).put("error", errorText(String.valueOf(t)));
                    }
                    break;
                }
                case "SCENARIO_EXIT": {
                    Map<String, Object> rec = runtime(call(event, "source"));
                    Object result = call(event, "result");
                    boolean failed = (Boolean) call(result, "isFailed");
                    rec.put("status", failed ? "failed" : "passed");
                    rec.put("durationMs", call(result, "getDurationMillis"));
                    if (failed) {
                        Map<String, Object> where = new LinkedHashMap<>();
                        where.put("location", String.valueOf(call(result, "getFailedStepLocation")));
                        where.put("line", call(result, "getFailedStepLine"));
                        where.put("message", errorText(String.valueOf(call(result, "getFailureMessage"))));
                        rec.put("failure", where);
                    }
                    break;
                }
                default:
                    break;
            }
        }
    }

    private static Map<String, Object> runtime(Object rt) {
        Map<String, Object> existing = RUNTIMES.get(rt);
        if (existing != null) {
            return existing;
        }
        Map<String, Object> rec = new LinkedHashMap<>();
        rec.put("id", "r" + (ORDERED.size() + 1));
        rec.put("status", "running");
        rec.put("steps", new ArrayList<Object>());
        RUNTIMES.put(rt, rec);
        ORDERED.add(rec);
        try {
            Object scenario = call(rt, "getScenario");
            String name = String.valueOf(call(scenario, "getName"));
            rec.put("name", "null".equals(name) ? "" : name);
            rec.put("file", featureFile(call(scenario, "getFeature")));
            rec.put("line", call(scenario, "getLine"));
            try {
                if (Boolean.TRUE.equals(call(scenario, "isOutlineExample"))) {
                    rec.put("exampleIndex", call(scenario, "getExampleIndex"));
                }
            } catch (NoSuchMethodException ignored) {
                // Older runners cannot prove row identity.
            }
            List<String> tags = new ArrayList<>();
            Object effective = call(scenario, "getTagsEffective");
            if (effective instanceof Iterable) {
                for (Object tag : (Iterable<?>) effective) { tags.add(String.valueOf(tag)); }
            }
            rec.put("tags", tags);
        } catch (Throwable t) {
            debug("scenario info", t);
        }
        try {
            Object featureRuntime = call(rt, "getFeatureRuntime");
            rec.put("depth", call(featureRuntime, "getCallDepth"));
            rec.put("called", call(featureRuntime, "isCalled"));
        } catch (Throwable t) {
            debug("call depth", t);
        }
        try {
            Object caller = call(call(rt, "getFeatureRuntime"), "getCallerScenario");
            if (caller != null) {
                Map<String, Object> parent = runtime(caller);
                rec.put("parent", parent.get("id"));
                Map<String, Object> parentStep = CURRENT_STEP.get(caller);
                if (parentStep != null) { rec.put("calledFromLine", parentStep.get("line")); }
            }
        } catch (Throwable t) {
            debug("caller", t);
        }
        return rec;
    }

    private static void debug(String what, Throwable t) {
        if (System.getenv("KARATE_RECORDER_DEBUG") != null) {
            System.err.println("[recorder] " + what + ": " + rootMessage(t));
        }
    }

    private static Map<String, Object> newStep(Object step) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("status", "running");
        if (step != null) {
            try {
                out.put("line", call(step, "getLine"));
                out.put("keyword", String.valueOf(call(step, "getKeyword")));
                out.put("text", maskStep(String.valueOf(call(step, "getText"))));
                out.put("file", featureFile(call(step, "getFeature")));
            } catch (Throwable ignored) {
                // keep what we have
            }
        }
        out.put("startedAt", System.currentTimeMillis());
        out.put("exchanges", new ArrayList<Object>());
        return out;
    }

    @SuppressWarnings("unchecked")
    private static void addStep(Map<String, Object> rec, Map<String, Object> step) {
        List<Object> steps = (List<Object>) rec.get("steps");
        if (steps.size() < MAX_STEPS_PER_SCENARIO) {
            steps.add(step);
        } else {
            rec.put("stepsTruncated", Boolean.TRUE);
        }
    }

    private static String featureFile(Object feature) {
        try {
            Object path = call(call(feature, "getResource"), "getPath");
            return path == null ? "" : Paths.get(path.toString()).toAbsolutePath().normalize().toString();
        } catch (Throwable t) {
            return "";
        }
    }

    // ---- evidence -------------------------------------------------------------------------------------------

    private static Map<String, Object> exchange(Object request, Object response) throws Exception {
        Map<String, Object> out = new LinkedHashMap<>();
        Map<String, Object> req = new LinkedHashMap<>();
        req.put("method", String.valueOf(call(request, "getMethod")));
        req.put("url", maskPairs(String.valueOf(call(request, "getUrlAndPath")), true));
        Object params = call(request, "getParams");
        if (params instanceof Map && !((Map<?, ?>) params).isEmpty()) {
            Map<String, Object> masked = new LinkedHashMap<>();
            for (Map.Entry<?, ?> e : ((Map<?, ?>) params).entrySet()) {
                masked.put(String.valueOf(e.getKey()), SECRET_KEY.matcher(String.valueOf(e.getKey())).find() ? MASK : mask(String.valueOf(e.getValue())));
            }
            req.put("params", masked);
        }
        req.put("headers", headers(call(request, "getHeaders")));
        body(req, call(request, "getBody"), headerValue(call(request, "getHeaders"), "Content-Type"));
        out.put("request", req);
        if (response != null) {
            Map<String, Object> res = new LinkedHashMap<>();
            res.put("status", call(response, "getStatus"));
            res.put("timeMs", call(response, "getResponseTime"));
            res.put("headers", headers(call(response, "getHeaders")));
            out.put("response", res);
            res.put("contentType", headerValue(call(response, "getHeaders"), "Content-Type"));
            responseBody(res, response);
        }
        return out;
    }

    /** Case-insensitive header lookup (servers send content-type in any case). */
    private static String headerValue(Object headers, String name) {
        if (headers instanceof Map) {
            for (Map.Entry<?, ?> e : ((Map<?, ?>) headers).entrySet()) {
                if (name.equalsIgnoreCase(String.valueOf(e.getKey()))) {
                    Object v = e.getValue();
                    return v instanceof Iterable ? String.join(", ", toStrings((Iterable<?>) v)) : String.valueOf(v);
                }
            }
        }
        return "";
    }

    /**
     * Masks the values of secret-looking names in a query string ({@code url=true}) or a form-encoded body, and
     * remembers them so repeats elsewhere are masked too.
     */
    private static String maskPairs(String text, boolean url) {
        int start = url ? text.indexOf('?') : -1;
        if (url && start < 0) {
            return text;
        }
        String[] pairs = text.substring(start + 1).split("&", -1);
        for (int i = 0; i < pairs.length; i++) {
            int eq = pairs[i].indexOf('=');
            if (eq < 0 || !SECRET_KEY.matcher(decode(pairs[i].substring(0, eq))).find()) {
                continue;
            }
            String raw = pairs[i].substring(eq + 1);
            remember(raw, 0);
            remember(decode(raw), 0);
            pairs[i] = pairs[i].substring(0, eq + 1) + MASK;
        }
        return text.substring(0, start + 1) + String.join("&", pairs);
    }

    private static String decode(String value) {
        try {
            return java.net.URLDecoder.decode(value, StandardCharsets.UTF_8);
        } catch (IllegalArgumentException e) {
            return value;
        }
    }

    private static Map<String, Object> headers(Object headers) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (headers instanceof Map) {
            for (Map.Entry<?, ?> e : ((Map<?, ?>) headers).entrySet()) {
                String name = String.valueOf(e.getKey());
                Object value = e.getValue();
                String joined = value instanceof Iterable ? String.join(", ", toStrings((Iterable<?>) value)) : String.valueOf(value);
                boolean sensitive = SECRET_KEY.matcher(name).find() || SECRET_VALUE.matcher(joined.trim()).find();
                if (sensitive) { remember(value, 0); }
                if ("Set-Cookie".equalsIgnoreCase(name) || "Cookie".equalsIgnoreCase(name)) {
                    for (String part : joined.split("[;,]")) {
                        int equals = part.indexOf('=');
                        if (equals < 1) {continue;}
                        String key = part.substring(0, equals).trim();
                        if (key.matches("(?i)path|domain|max-age|expires|samesite")) {continue;}
                        String secret = part.substring(equals + 1).trim().replaceAll("^\"|\"$", "");
                        for (String form : List.of(secret, decode(secret))) {
                            if (!form.isEmpty() && SEEN_SECRETS.size() < MAX_REMEMBERED_SECRETS) { SEEN_SECRETS.add(form); }
                        }
                    }
                }
                out.put(name, sensitive ? MASK : joined);
            }
        }
        return out;
    }

    private static List<String> toStrings(Iterable<?> items) {
        List<String> out = new ArrayList<>();
        for (Object item : items) { out.add(String.valueOf(item)); }
        return out;
    }

    /** Sets body, bodyState and bodyBytes on a request or response map from raw bytes. */
    private static void body(Map<String, Object> target, Object rawBytes, Object contentType) {
        if (rawBytes == null) {
            return; // response bodies are filled by responseBody
        }
        byte[] bytes = (byte[]) rawBytes;
        applyBody(target, bytes, contentType == null ? "" : String.valueOf(contentType));
    }

    private static void responseBody(Map<String, Object> res, Object response) {
        try {
            Object raw = null;
            try { raw = call(response, "getBody"); } catch (Throwable ignored) { /* fall back to string */ }
            Object type = res.get("contentType");
            String contentType = type == null ? "" : String.valueOf(type);
            if (raw instanceof byte[]) {
                applyBody(res, (byte[]) raw, contentType);
            } else {
                Object text = call(response, "getBodyString");
                if (text == null) {
                    res.put("bodyState", "unavailable");
                } else {
                    applyBody(res, ((String) text).getBytes(StandardCharsets.UTF_8), contentType);
                }
            }
        } catch (Throwable t) {
            res.put("bodyState", "unavailable");
        }
    }

    private static void applyBody(Map<String, Object> target, byte[] bytes, String contentType) {
        target.put("contentType", contentType);
        if (bytes.length == 0) {
            target.put("bodyState", "empty");
            return;
        }
        target.put("bodyBytes", bytes.length);
        if (isBinary(contentType, bytes)) {
            target.put("bodyState", "binary");
            return;
        }
        if (BODY_CHARS.get() >= MAX_TOTAL_BODY_CHARS) {
            bodiesOmitted = true;
            target.put("bodyState", "unavailable");
            return;
        }
        String text = new String(bytes, StandardCharsets.UTF_8);
        BODY_CHARS.addAndGet(Math.min(text.length(), maxBody));
        boolean truncated = text.length() > maxBody;
        if (truncated) {
            // An incomplete JSON string or XML element cannot be redacted reliably.
            target.put("body", MASK);
            target.put("bodyState", "truncated");
            return;
        }
        if (contentType.toLowerCase(Locale.ROOT).contains("x-www-form-urlencoded")) {
            target.put("body", maskText(maskPairs(text, false)));
        } else {
            target.put("body", maskBody(text, contentType));
        }
        target.put("bodyState", "ok");
    }

    private static boolean isBinary(String contentType, byte[] bytes) {
        String type = contentType.toLowerCase(Locale.ROOT);
        if (type.contains("json") || type.contains("xml") || type.startsWith("text/") || type.contains("javascript")
            || type.contains("x-www-form-urlencoded") || type.contains("graphql")) {
            return false;
        }
        if (type.startsWith("image/") || type.startsWith("audio/") || type.startsWith("video/") || type.contains("octet-stream")
            || type.contains("pdf") || type.contains("zip") || type.contains("multipart")) {
            return true;
        }
        int limit = Math.min(bytes.length, 512);
        for (int i = 0; i < limit; i++) {
            if (bytes[i] == 0) { return true; }
        }
        return false;
    }

    private static String maskBody(String text, String contentType) {
        String trimmed = text.trim();
        if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
            try {
                return KarateWorkbenchHost.Json.write(maskValue(KarateWorkbenchHost.Json.parse(trimmed), false, 0));
            } catch (Throwable ignored) {
                // not valid JSON; fall through to text masking
            }
        }
        return maskStep(text);
    }

    private static String maskText(String text) {
        return maskElements(INLINE_SECRET.matcher(text).replaceAll(MASK));
    }

    /** XML elements with secret-looking names. */
    private static String maskElements(String text) {
        if (text.indexOf('<') < 0) {
            return text;
        }
        java.util.regex.Matcher m = SECRET_ELEMENT.matcher(text);
        StringBuilder out = new StringBuilder();
        while (m.find()) {
            String secret = m.group(3).trim();
            if (secret.startsWith("<![CDATA[")) { secret = secret.substring(9, secret.length() - 3); }
            remember(secret, 0);
            String attributes = m.group(2) == null ? "" : m.group(2);
            m.appendReplacement(out, java.util.regex.Matcher.quoteReplacement("<" + m.group(1) + attributes + ">" + MASK + "</" + m.group(1) + ">"));
        }
        m.appendTail(out);
        return out.toString();
    }

    /** Step source can hold literal secrets (def password = '...', header Authorization = 'Bearer ...'). */
    private static String maskStep(String text) {
        if (SECRET_KEY.matcher(text).find() && text.matches("(?s).*[0-9`].*")) { return MASK; }
        String masked = SECRET_ASSIGNMENT.matcher(maskText(text)).replaceAll("$1$2" + MASK + "$2");
        return NUMERIC_SECRET.matcher(masked).replaceAll("$1" + MASK);
    }

    private static String mask(String text) {
        return text == null ? null : maskText(text);
    }

    private static Object maskValue(Object value, boolean keyIsSecret, int depth) {
        if (keyIsSecret && value != null) {
            remember(value, 0);
            return MASK;
        }
        if (value instanceof String && SECRET_VALUE.matcher(((String) value).trim()).find()) {
            return MASK;
        }
        if (depth > 20) {
            return MASK;
        }
        if (value instanceof Map) {
            Map<String, Object> out = new LinkedHashMap<>();
            for (Map.Entry<?, ?> e : ((Map<?, ?>) value).entrySet()) {
                String key = String.valueOf(e.getKey());
                out.put(key, maskValue(e.getValue(), SECRET_KEY.matcher(key).find(), depth + 1));
            }
            return out;
        }
        if (value instanceof List) {
            List<Object> out = new ArrayList<>();
            for (Object item : (List<?>) value) { out.add(maskValue(item, false, depth + 1)); }
            return out;
        }
        return value;
    }

    // ---- variables ------------------------------------------------------------------------------------------

    private static Map<String, Object> variables(Object runtime) {
        Map<String, Object> out = new LinkedHashMap<>();
        try {
            int[] budget = {VARIABLE_CHAR_BUDGET};
            int count = 0;
            for (Map.Entry<?, ?> e : ((Map<?, ?>) call(runtime, "getAllVariables")).entrySet()) {
                String name = String.valueOf(e.getKey());
                if (HIDDEN_VARS.contains(name)) { continue; }
                if (++count > MAX_VARIABLES) {
                    out.put("…", "more variables omitted");
                    break;
                }
                if (SECRET_KEY.matcher(name).find()) { remember(e.getValue(), 0); }
                out.put(name, SECRET_KEY.matcher(name).find() ? MASK : safe(e.getValue(), 0, budget));
            }
        } catch (Throwable t) {
            out.put("…", "variables unavailable: " + rootMessage(t));
        }
        return out;
    }

    private static Object safe(Object value, int depth, int[] budget) {
        if (value == null || value instanceof Boolean || value instanceof Number) {
            return value;
        }
        if (budget[0] <= 0) {
            return "…(truncated)";
        }
        if (value instanceof CharSequence) {
            String s = value.toString();
            if (SECRET_VALUE.matcher(s.trim()).find()) { return MASK; }
            if (s.length() > VARIABLE_STRING_LIMIT) { s = s.substring(0, VARIABLE_STRING_LIMIT) + "…"; }
            budget[0] -= s.length();
            return maskText(s);
        }
        if (depth > 8) {
            return "…";
        }
        if (value instanceof Map) {
            Map<String, Object> out = new LinkedHashMap<>();
            for (Map.Entry<?, ?> e : ((Map<?, ?>) value).entrySet()) {
                String key = String.valueOf(e.getKey());
                budget[0] -= key.length();
                if (SECRET_KEY.matcher(key).find()) { remember(e.getValue(), 0); }
                out.put(key, SECRET_KEY.matcher(key).find() ? MASK : safe(e.getValue(), depth + 1, budget));
            }
            return out;
        }
        if (value instanceof Iterable) {
            List<Object> out = new ArrayList<>();
            for (Object item : (Iterable<?>) value) { out.add(safe(item, depth + 1, budget)); }
            return out;
        }
        if (value instanceof byte[]) {
            return "[" + ((byte[]) value).length + " bytes]";
        }
        return "[" + value.getClass().getSimpleName() + "]";
    }

    // ---- reflection helpers ---------------------------------------------------------------------------------

    static Object call(Object target, String name, Object... args) throws Exception {
        if (target == null) {
            return null;
        }
        for (Method method : target.getClass().getMethods()) {
            if (method.getName().equals(name) && method.getParameterCount() == args.length && accepts(method, args)) {
                try {
                    return method.invoke(target, args);
                } catch (IllegalAccessException e) {
                    method.setAccessible(true);
                    return method.invoke(target, args);
                } catch (InvocationTargetException e) {
                    Throwable cause = e.getCause();
                    throw cause instanceof Exception ? (Exception) cause : e;
                }
            }
        }
        throw new NoSuchMethodException(target.getClass().getName() + "." + name);
    }

    /** Karate's builder has overloads (for example listener); pick the one whose parameters fit the arguments. */
    private static boolean accepts(Method method, Object[] args) {
        Class<?>[] types = method.getParameterTypes();
        for (int i = 0; i < types.length; i++) {
            Class<?> type = types[i];
            if (type.isPrimitive()) {
                type = type == int.class ? Integer.class : type == boolean.class ? Boolean.class : type == long.class ? Long.class
                    : type == double.class ? Double.class : type;
            }
            if (args[i] != null && !type.isInstance(args[i])) {
                return false;
            }
        }
        return true;
    }

    static int intOf(Object target, String name) {
        try {
            return ((Number) call(target, name)).intValue();
        } catch (Throwable t) {
            return 0;
        }
    }

    static String karateVersion(Class<?> runner) {
        try {
            String v = runner.getPackage().getImplementationVersion();
            return v == null ? "" : v;
        } catch (Throwable t) {
            return "";
        }
    }

    static String rootMessage(Throwable t) {
        Throwable root = t instanceof InvocationTargetException && t.getCause() != null ? t.getCause() : t;
        return root.getClass().getSimpleName() + ": " + root.getMessage();
    }

    static Object objectMethod(Object proxy, Method method, Object[] args) {
        switch (method.getName()) {
            case "toString": return "KarateRecorderHost.listener";
            case "hashCode": return System.identityHashCode(proxy);
            case "equals": return proxy == args[0];
            default: return null;
        }
    }
}
