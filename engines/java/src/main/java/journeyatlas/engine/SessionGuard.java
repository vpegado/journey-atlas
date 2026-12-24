package journeyatlas.engine;

import java.util.Map;

/**
 * A guard that also reads the session that acts or, when a step is drawn, reads, such as to ask for a
 * recent sign-in. The session is null with sessions off, for a timer and in previews.
 */
@FunctionalInterface
public interface SessionGuard extends Guard {
    @Override
    boolean test(Map<String, Object> context, Session session);

    @Override
    default boolean test(Map<String, Object> context) {
        return test(context, null);
    }
}
