package journeyatlas.engine;

import java.util.Map;

/** A named rule a transition or decision checks. Pure: it reads only the context, or as a {@link SessionGuard} the session too. */
@FunctionalInterface
public interface Guard {
    boolean test(Map<String, Object> context);

    /** What the engine calls. */
    default boolean test(Map<String, Object> context, Session session) {
        return test(context);
    }
}
