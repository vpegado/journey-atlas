package journeyatlas.renderer

/**
 * Where an app keeps the token that proves its session, when the engine's host issues them; see
 * "Tokens" in engines/README.md. Whoever has the token is the person, so keep it where only the app
 * can read it: the `compose` library's `KeystoreSessionStore` does.
 */
public interface SessionStore {
    /** The token, or null before the first session and after signing out. */
    public suspend fun token(): String?

    /** Replaces the token, or forgets it when null. */
    public suspend fun save(token: String?)
}

/** Keeps the token only as long as the app runs, such as for tests. */
public class MemorySessionStore(@Volatile private var token: String? = null) : SessionStore {
    override suspend fun token(): String? = token

    override suspend fun save(token: String?) {
        this.token = token
    }
}
