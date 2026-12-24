package journeyatlas.engine;

import java.util.Map;

/** A side effect that also gets the session that acts, to read it or sign it in or out. It is null with sessions off. */
@FunctionalInterface
public interface SessionService extends Service {
    @Override
    Map<String, Object> call(Map<String, Object> context, ActingSession session) throws Exception;

    @Override
    default Map<String, Object> call(Map<String, Object> context) throws Exception {
        return call(context, null);
    }
}
