package io.karatelabs.core;

/** Compile-time stand-in for Karate's RunListener (same method descriptor). Never packaged. */
public interface RunListener {
    boolean onEvent(RunEvent event);
}
