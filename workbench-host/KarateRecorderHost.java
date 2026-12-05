import java.io.FileDescriptor;
import java.io.FileOutputStream;
import java.io.PrintStream;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Proxy;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Standalone flight recorder run: runs features to completion through Karate's public {@code Runner} and writes one
 * bundle (see {@link KarateRecorder}). The extension itself uses {@link KarateRecorderListener} through Karate's
 * command line; this entry point is for tests and scripts.
 *
 * <p>Usage: {@code KarateRecorderHost --out bundle.json [--env e] [--configDir d] [--workDir d] [--maxBody n]
 * feature-or-dir...}. On completion one JSON line is printed on the original stdout:
 * {@code {"bundle":..., "passed":n, "failed":n}} (Karate's own console output goes to stderr).
 */
public class KarateRecorderHost {
    public static void main(String[] args) throws Exception {
        PrintStream proto = new PrintStream(new FileOutputStream(FileDescriptor.out), true, "UTF-8");
        System.setOut(System.err);
        String out = null;
        String env = "";
        String configDir = "";
        String workDir = "";
        List<String> paths = new ArrayList<>();
        for (int i = 0; i < args.length; i++) {
            switch (args[i]) {
                case "--out": out = args[++i]; break;
                case "--env": env = args[++i]; break;
                case "--configDir": configDir = args[++i]; break;
                case "--workDir": workDir = args[++i]; break;
                case "--maxBody": KarateRecorder.configure(Integer.parseInt(args[++i])); break;
                default: paths.add(args[i]);
            }
        }
        if (out == null || paths.isEmpty()) {
            System.err.println("Usage: KarateRecorderHost --out bundle.json [--env e] [--configDir d] [--workDir d] [--maxBody n] feature...");
            System.exit(2);
            return;
        }

        Class<?> runnerCls;
        Class<?> listenerCls;
        try {
            runnerCls = Class.forName("io.karatelabs.core.Runner");
            listenerCls = Class.forName("io.karatelabs.core.RunListener");
            Class.forName("io.karatelabs.core.HttpRunEvent");
        } catch (ClassNotFoundException e) {
            System.err.println("This Karate version does not offer run events. Use Karate 2.1 or newer.");
            System.exit(3);
            return;
        }

        InvocationHandler handler = (proxy, method, a) -> {
            if (method.getName().equals("onEvent")) {
                KarateRecorder.handle(a[0]);
                return Boolean.TRUE;
            }
            return KarateRecorder.objectMethod(proxy, method, a);
        };
        Object listener = Proxy.newProxyInstance(listenerCls.getClassLoader(), new Class<?>[] {listenerCls}, handler);

        Object builder = runnerCls.getMethod("path", String[].class).invoke(null, (Object) paths.toArray(new String[0]));
        if (!env.isEmpty()) { builder = KarateRecorder.call(builder, "karateEnv", env); }
        if (!configDir.isEmpty()) { builder = KarateRecorder.call(builder, "configDir", configDir); }
        if (!workDir.isEmpty()) { builder = KarateRecorder.call(builder, "workingDir", workDir); }
        builder = KarateRecorder.call(builder, "outputDir", Files.createTempDirectory("karate-record").toString());
        builder = KarateRecorder.call(builder, "outputHtmlReport", Boolean.FALSE);
        builder = KarateRecorder.call(builder, "outputConsoleSummary", Boolean.FALSE);
        builder = KarateRecorder.call(builder, "listener", listener);

        long started = System.currentTimeMillis();
        Object result = null;
        String failure = null;
        try {
            result = KarateRecorder.call(builder, "parallel", 1);
        } catch (Throwable t) {
            failure = KarateRecorder.rootMessage(t);
        }
        int passed = result == null ? 0 : KarateRecorder.intOf(result, "getScenarioPassedCount");
        int failed = result == null ? 0 : KarateRecorder.intOf(result, "getScenarioFailedCount");
        String json = KarateRecorder.bundleJson(started, System.currentTimeMillis(), env, failure, passed, failed, failure == null,
            KarateRecorder.karateVersion(runnerCls));
        KarateRecorder.write(Paths.get(out), json);

        Map<String, Object> done = new LinkedHashMap<>();
        done.put("bundle", Paths.get(out).toAbsolutePath().toString());
        done.put("passed", passed);
        done.put("failed", failed);
        if (failure != null) { done.put("error", failure); }
        proto.println(KarateWorkbenchHost.Json.write(done));
        System.exit(failure != null ? 1 : 0);
    }
}
