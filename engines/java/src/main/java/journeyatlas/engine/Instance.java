package journeyatlas.engine;

import java.util.Map;

/** One journey instance as stored. Immutable; a transition makes a new one. */
record Instance(
        String id,
        String journey,
        int version,
        String state,
        Map<String, Object> context,
        int etag,
        boolean fin,
        String outcome,
        String timerEvent,
        Long timerDue,
        /** While the timer is paused for a fallback step: the time it had left, in ms. Otherwise null. */
        Long timerLeft,
        /** While the step is a fallback: when it first was, in ms since 1970. Otherwise null. */
        Long fallbackSince,
        /** The instance this one went on to when it ended, from its final state's then; null for none. */
        Ref next,
        /** The instance this one called and waits for, while it is in a call state; otherwise null. */
        Ref call,
        /** The instance that called this one; null for none. */
        Ref caller,
        /** The session it was started in, or that of the instance that led to it; null when it has none. */
        String session) {

    /** An instance of another journey. */
    record Ref(String journey, String id) {}
}
