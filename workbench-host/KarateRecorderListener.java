import io.karatelabs.core.RunEvent;
import io.karatelabs.core.RunListener;

import java.nio.file.Paths;

/**
 * Attaches the flight recorder to Karate's own command line: {@code karate run --listener KarateRecorderListener}
 * with {@code -DkarateRecorder.out=bundle.json}. Karate keeps running exactly as before (same tags, threads, reports
 * and exit code); this only observes. Compiled against stand-in interfaces (see {@code stubs/}) so building it needs
 * only a JDK, not a Karate jar; at run time it links to Karate's real {@code RunListener}.
 *
 * <p>Properties: {@code karateRecorder.out} (required), {@code karateRecorder.maxBody}, {@code karateRecorder.env}.
 * The bundle is written when the suite exits, and again as incomplete if the JVM stops first.
 */
public class KarateRecorderListener implements RunListener {
    private final String out = System.getProperty("karateRecorder.out", "");
    private final String env = System.getProperty("karateRecorder.env", "");
    private final long started = System.currentTimeMillis();
    private volatile boolean written;

    public KarateRecorderListener() {
        KarateRecorder.beginRun();
        String max = System.getProperty("karateRecorder.maxBody", "");
        if (!max.isEmpty()) {
            try {
                KarateRecorder.configure(Integer.parseInt(max));
            } catch (NumberFormatException ignored) {
                // keep the default
            }
        }
        if (!out.isEmpty()) {
            Runtime.getRuntime().addShutdownHook(new Thread(() -> flush(false), "karate-recorder-flush"));
        }
    }

    @Override
    public boolean onEvent(RunEvent event) {
        KarateRecorder.handle(event);
        try {
            if (!out.isEmpty() && "SUITE_EXIT".equals(String.valueOf(KarateRecorder.call(event, "getType")))) {
                flush(true);
            }
        } catch (Throwable ignored) {
            // never affect the run
        }
        return true;
    }

    private synchronized void flush(boolean complete) {
        if (written) {
            return;
        }
        try {
            String json = KarateRecorder.bundleJson(started, System.currentTimeMillis(), env, null, null, null, complete, "");
            KarateRecorder.write(Paths.get(out), json);
            written = true;
        } catch (Throwable t) {
            System.err.println("[recorder] could not write " + out + ": " + KarateRecorder.rootMessage(t));
        }
    }
}
