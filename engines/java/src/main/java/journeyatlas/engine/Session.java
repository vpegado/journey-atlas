package journeyatlas.engine;

import java.time.Instant;

/**
 * The session that acts or reads, as guards see it.
 *
 * @param user the person signed in, or null while the session is anonymous
 * @param signedInAt when they last signed in; null when the engine was not told, as when only identify names the user
 * @param level how strongly they signed in, in the host's own words, such as "bankid"; null when not told
 */
public record Session(String id, String user, Instant signedInAt, String level) {}
