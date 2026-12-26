package journeyatlas.engine;

import java.util.List;
import java.util.Map;

/** A compiled, validated journey definition. */
record Journey(
        String id,
        String name,
        int version,
        String tier,
        List<Object> channels,
        List<String> locales,
        List<String> contextKeys,
        /** The context paths a client may set when it starts an instance, each split into its keys. */
        List<List<String>> startContext,
        /** The context paths marked personal or sensitive. */
        List<Marks.Mark> marks,
        /** For each state, the sensitive values its view does not name, which its answers leave out. */
        Map<String, List<Marks.Withheld>> withheld,
        /** How long instances are kept; null for good. */
        Retention retention,
        /** Where the journey is found in addresses: its {@code path}, or its id when it has none. */
        String path,
        /** The stage each state is in; a state in no stage is left out. */
        Map<String, String> stageOf,
        String initial,
        Map<String, State> states,
        Map<String, Transition> anyEvents,
        List<Timer> timers,
        /** The health thresholds, by dimension; null when the journey has no health block. */
        Map<String, Health.Threshold> health,
        Map<String, Object> raw) {

    /** {@code checkRequired}: whether the event needs the step's required fields filled. False for ways out, such as Back. */
    record Transition(String target, String guard, String invoke, String onError, boolean checkRequired) {}

    /** pausesOnFallback: whether a fallback step pauses it; false for a deadline outside the journey. */
    record Timer(String event, long after, String target, boolean pausesOnFallback) {}

    record State(
            String name,
            boolean fin,
            String outcome,
            /** What the state is called, for a page title, as copy; null for none. */
            Map<String, Object> title,
            Map<String, Object> view,
            Map<String, Transition> on,
            /** A decision state's transitions, tried in order; null for every other state. */
            List<Transition> always,
            List<Schemas.Input> inputs,
            /** Context data providers that run, in order, whenever an instance comes to rest here. */
            List<String> load,
            /** Where the instance goes instead when a provider in load fails; null to fail the transition. */
            String onLoadError,
            /** On a final state: the journey an instance goes on to when it ends here; null for none. */
            Then then,
            /** The journey an instance in this state calls and waits for; null for every other state. */
            Call call) {}

    /** A journey to go on to, and its initial context: context path in it to context path in this one. */
    record Then(String journey, Map<String, String> context) {}

    /**
     * A journey a state calls: its initial context, as in Then, where the caller goes for each outcome it
     * can end in, and onError: where when it cannot start, or ends in an outcome not in on.
     */
    record Call(String journey, Map<String, String> context, Map<String, Return> on, String onError) {}

    /** Where a caller goes on, with values it takes: context path in it to context path in the called journey. */
    record Return(String target, Map<String, String> context) {}
}
