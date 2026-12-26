package journeyatlas.host;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

/** Reads the environment variables shared by every engine in this repository; see engines/README.md. */
record Config(
        int port,
        List<Path> journeyDirs,
        /** Candidate versions of those journeys; see "Gradual release" in engines/README.md. */
        List<Path> candidateDirs,
        List<Path> copyFiles,
        Path schemaDir,
        String databaseUrl,
        String analyticsLog,
        long timerPollMs,
        long invokeTimeoutMs,
        long fallbackPauseMaxMs,
        long retentionPollMs,
        /** 0 keeps sessions for good. */
        long sessionKeepMs,
        String defaultLocale,
        List<Path> coverageFiles,
        boolean inspector,
        /** Who may reach an instance: anyone (open), a session with a token this host issues (tokens), or one a gateway vouches for (gateway). */
        String sessions,
        /** With tokens, how long a token lasts. */
        long sessionTtlMs,
        /** With a gateway, what it signs Journey-Session with. */
        String sessionSecret,
        /** The oldest supported apps, which validation checks the journeys against. */
        Path supportedApps) {

    static Config load(Map<String, String> env) {
        Path root = findRoot();
        String analytics = env.getOrDefault("ANALYTICS_LOG", "hosts/java/data/analytics.ndjson");
        return new Config(
                Integer.parseInt(env.getOrDefault("PORT", "4003")),
                list(root, env.getOrDefault("JOURNEY_DIRS", "journeys")),
                list(root, env.getOrDefault("CANDIDATE_DIRS", "")),
                list(root, env.getOrDefault("COPY_FILES", "copy/catalog.json")),
                root.resolve(env.getOrDefault("SCHEMA_DIR", "schemas/components")),
                // Through the socket file of engines/postgres.sh, which is cheaper than TCP.
                env.getOrDefault("DATABASE_URL", "postgres://atlas@localhost/atlas_java?host="
                        + URLEncoder.encode(root.resolve("engines/.postgres").toString(), StandardCharsets.UTF_8)),
                analytics.equals("-") ? "-" : root.resolve(analytics).toString(),
                Long.parseLong(env.getOrDefault("TIMER_POLL_MS", "1000")),
                Long.parseLong(env.getOrDefault("INVOKE_TIMEOUT_MS", "10000")),
                Long.parseLong(env.getOrDefault("FALLBACK_PAUSE_MAX_MS", String.valueOf(30L * 24 * 3600 * 1000))),
                Long.parseLong(env.getOrDefault("RETENTION_POLL_MS", "3600000")),
                Long.parseLong(env.getOrDefault("SESSION_KEEP_MS", "0")),
                env.getOrDefault("DEFAULT_LOCALE", "en"),
                list(root, env.getOrDefault("COVERAGE_FILES", "conformance/coverage.ndjson")),
                "true".equals(env.get("INSPECTOR")),
                sessions(env),
                Long.parseLong(env.getOrDefault("SESSION_TTL_MS", String.valueOf(24L * 3600 * 1000))),
                env.getOrDefault("SESSION_SECRET", ""),
                root.resolve(env.getOrDefault("SUPPORTED_APPS", "design-system/supported.json")));
    }

    private static String sessions(Map<String, String> env) {
        String sessions = env.getOrDefault("SESSIONS", "").isEmpty() ? "tokens" : env.get("SESSIONS");
        if (!List.of("open", "tokens", "gateway").contains(sessions)) throw new IllegalArgumentException("SESSIONS must be tokens, gateway or open");
        if (sessions.equals("gateway") == env.getOrDefault("SESSION_SECRET", "").isEmpty()) {
            throw new IllegalArgumentException("SESSIONS=gateway and SESSION_SECRET go together");
        }
        return sessions;
    }

    private static List<Path> list(Path root, String value) {
        return Arrays.stream(value.split(":")).filter(s -> !s.isEmpty()).map(root::resolve).toList();
    }

    /** The repository root, which file paths are relative to. */
    static Path root() {
        return findRoot();
    }

    /** The repository root: ATLAS_ROOT if set, else the nearest parent of the working directory with a mise.toml. */
    private static Path findRoot() {
        String explicit = System.getenv("ATLAS_ROOT");
        if (explicit != null) return Path.of(explicit).toAbsolutePath();
        for (Path p = Path.of("").toAbsolutePath(); p != null; p = p.getParent()) {
            if (Files.exists(p.resolve("mise.toml")) && Files.isDirectory(p.resolve("schemas"))) return p;
        }
        throw new IllegalStateException("cannot find the repository root; set ATLAS_ROOT");
    }
}
