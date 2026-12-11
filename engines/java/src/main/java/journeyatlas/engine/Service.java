package journeyatlas.engine;

import java.util.Map;

/**
 * A side effect a transition names with {@code invoke}. It returns the part of the context to merge,
 * or null for nothing, and fails by throwing. A call that runs past the engine's invoke timeout has
 * failed too, and its thread is interrupted.
 */
@FunctionalInterface
public interface Service {
    Map<String, Object> call(Map<String, Object> context) throws Exception;
}
