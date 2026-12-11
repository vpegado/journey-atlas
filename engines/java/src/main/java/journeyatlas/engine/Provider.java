package journeyatlas.engine;

import java.util.Map;

/**
 * A context data provider a state names with {@code load}. It runs each time an instance comes to
 * rest in that state, with the same contract as a {@link Service}, but should only read: it can run
 * more than once for the same state.
 */
@FunctionalInterface
public interface Provider {
    Map<String, Object> call(Map<String, Object> context) throws Exception;
}
