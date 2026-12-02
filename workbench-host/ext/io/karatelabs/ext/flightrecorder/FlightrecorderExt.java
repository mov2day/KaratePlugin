package io.karatelabs.ext.flightrecorder;

import io.karatelabs.core.Ext;
import io.karatelabs.core.RunEvent;

import java.lang.reflect.Method;

/**
 * Attaches the flight recorder to Gradle and Maven runs, where Karate's {@code --listener} option is not available.
 * The extension adds this class and a {@code karate-boot.js} containing {@code boot.ext('flightrecorder')} to the
 * test classpath; the name of this package and class is the one Karate derives from that call. It forwards every event
 * to {@code KarateRecorderListener}, which lives in the default package and is therefore reached by reflection.
 * Without the {@code karateRecorder.out} property it does nothing.
 */
public class FlightrecorderExt implements Ext {
    private final Object listener = create();
    private final Method onEvent = find(listener);

    private static Object create() {
        if (System.getProperty("karateRecorder.out", "").isEmpty()) {
            return null;
        }
        try {
            return Class.forName("KarateRecorderListener").getConstructor().newInstance();
        } catch (Throwable t) {
            System.err.println("[recorder] could not start: " + t);
            return null;
        }
    }

    private static Method find(Object target) {
        if (target == null) {
            return null;
        }
        try {
            return target.getClass().getMethod("onEvent", RunEvent.class);
        } catch (NoSuchMethodException e) {
            return null;
        }
    }

    @Override
    public boolean onEvent(RunEvent event) {
        if (onEvent != null) {
            try {
                onEvent.invoke(listener, event);
            } catch (Throwable ignored) {
                // never affect the run
            }
        }
        return true;
    }
}
