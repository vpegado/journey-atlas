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
        Long fallbackSince) {}
