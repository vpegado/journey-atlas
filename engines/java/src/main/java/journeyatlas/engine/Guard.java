package journeyatlas.engine;

import java.util.Map;

/** A named rule a transition or decision checks. Pure: it reads only the context. */
@FunctionalInterface
public interface Guard {
    boolean test(Map<String, Object> context);
}
