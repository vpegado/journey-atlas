package journeyatlas.engine;

import jakarta.servlet.http.HttpServletRequest;
import java.sql.SQLException;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.function.BiFunction;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * The journey engine as a library. A host gives it its journeys, its design system's component
 * schemas and copy, and its own guards, side effects and context data providers. Defined as a
 * Spring bean, it is served by {@link JourneyAtlasAutoConfiguration} under its base path.
 *
 * <pre>{@code
 * @Bean
 * JourneyAtlas journeyAtlas() {
 *     return JourneyAtlas.builder()
 *             .journeys(JourneyFiles.readJourneyDirs(List.of(Path.of("journeys"))))
 *             .components(JourneyFiles.readJsonDir(Path.of("design-system/schemas")))
 *             .copy(JourneyFiles.readCopyFiles(List.of(Path.of("copy/catalog.json"))))
 *             .guard("hasFunds", ctx -> ...)
 *             .service("payments.send", ctx -> ...)
 *             .provider("accounts.balance", ctx -> ...)
 *             .databaseUrl(System.getenv("DATABASE_URL"))
 *             .basePath("/journeys-api")
 *             .identify(request -> sessions.callerOf(request))
 *             .build();
 * }
 * }</pre>
 */
public final class JourneyAtlas implements AutoCloseable {
    private static final Logger log = LoggerFactory.getLogger(JourneyAtlas.class);

    /** A journey definition with where it came from, such as its file, which prefixes its errors. */
    public record Source(String source, Object definition) {}

    /** A file as read from disk: its path, relative to the host's base folder, and its text, byte for byte. */
    public record SourceFile(String path, String text) {}

    private final Engine engine;
    private final Store store;
    private final Changes changes;
    private final ScheduledExecutorService sweeper;
    private final Authoring authoring;

    private JourneyAtlas(Engine engine, Store store, Changes changes, ScheduledExecutorService sweeper, Authoring authoring) {
        this.engine = engine;
        this.store = store;
        this.changes = changes;
        this.sweeper = sweeper;
        this.authoring = authoring;
    }

    public static Builder builder() {
        return new Builder();
    }

    /** The ids of the journeys this engine serves, sorted. */
    public List<String> journeyIds() {
        return engine.journeys.keySet().stream().sorted().toList();
    }

    /** The path the journey API is served under, such as "/journeys-api"; "" for the root. */
    public String basePath() {
        return engine.options.basePath();
    }

    /** An instance the host started: its journey, its id and its URL in the API. */
    public record Started(String journey, String id, String href) {}

    /**
     * Starts an instance from the host's own code, such as when a bank's monitoring asks a customer
     * about a payment. The host answers for the context, which is not checked against the journey's
     * startContext.
     *
     * @param channel recorded on the start, as Journey-Channel is
     * @param owner whose the instance is, so they can reach it with sessions on; null for no one
     */
    public Started start(String journeyId, Map<String, Object> context, String channel, Caller owner) throws SQLException {
        return start(journeyId, context, channel, owner, owner == null ? null : owner.key());
    }

    /**
     * As above, with what decides the version it starts on while the journey has a candidate, such as a
     * device's id, in place of the owner's own key, user or session.
     */
    public Started start(String journeyId, Map<String, Object> context, String channel, Caller owner, String key) throws SQLException {
        Session session = owner == null ? null : engine.openSession(owner);
        String id = session == null ? null : session.id();
        Engine.ReleasedTo to = new Engine.ReleasedTo(key, session == null ? null : session.user(), id, null);
        Instance instance = engine.start(engine.choose(journeyId, to), context, new Engine.Who(channel, null, id), null, to);
        return new Started(instance.journey(), instance.id(), basePath() + "/journeys/" + instance.journey() + "/instances/" + instance.id());
    }

    /**
     * Changes the share of new instances that start on a journey's candidate, at once and in every process.
     * Those already on it run on. Who changed it and why is kept.
     *
     * @param share in percent, from 0, which stops the candidate, to 100, with at most two decimals
     */
    public Release release(String journeyId, double share, String by, String reason) throws SQLException {
        return engine.release(journeyId, share, by, reason);
    }

    /** The candidates loaded, with the share each has and how it came to it, by journey. */
    public List<Release> releases() throws SQLException {
        return engine.releases();
    }

    /**
     * Signs a session in from the host's own code, as after a sign-in outside any journey. The host
     * answers for having verified it.
     *
     * @param user the person, by the id identify uses for them
     * @param level how strongly they signed in, in the host's own words, for guards; may be null
     * @throws IllegalStateException when the session has ended or has another user
     */
    public void signIn(String session, String user, String level) throws SQLException {
        ActingSession.checkUser(user);
        Session signedIn = new Session(session, user, Instant.ofEpochMilli(System.currentTimeMillis()), level);
        try {
            engine.store.changeSession(new Store.SessionChange(signedIn, true, false));
        } catch (Store.SessionTaken e) {
            throw new IllegalStateException("the session has ended or has another user", e);
        }
    }

    /** Ends a session from the host's own code: its requests are refused, and its open change streams end. */
    public void signOut(String session) throws SQLException {
        engine.store.changeSession(new Store.SessionChange(new Session(session, null, null, null), false, true));
    }

    /**
     * Erases a person's data on request: deletes the instances of every session with this user id, with
     * their history, and every instance linked to them by {@code then} or {@code call}, and ends and
     * forgets those sessions. A finished instance that its journey's {@code keepAtLeast} still protects
     * stays as it is, and is deleted by the sweeper once that time has passed. Asking again is safe, and says
     * what is still to come. Not for a side effect to call about its own instance.
     */
    public Erasure eraseUser(String user) throws SQLException {
        return engine.erase(new Store.ErasureTarget(null, null, user));
    }

    /** As eraseUser, for one session, such as that of someone who never signed in. */
    public Erasure eraseSession(String session) throws SQLException {
        return engine.erase(new Store.ErasureTarget(null, session, null));
    }

    /** As eraseUser, for one instance and those linked to it. Its session stays as it is. */
    public Erasure eraseInstance(String instance) throws SQLException {
        return engine.erase(new Store.ErasureTarget(instance, null, null));
    }

    /**
     * A connection of the host's own to the database at a postgres:// URL, made as the engine makes
     * its own, so also through a Unix socket file. The host closes it.
     */
    public static java.sql.Connection connect(String databaseUrl) throws SQLException {
        return Store.connect(databaseUrl);
    }

    Engine engine() {
        return engine;
    }

    Changes changes() {
        return changes;
    }

    Authoring authoring() {
        return authoring;
    }

    /** Stops the timer sweeper and change streams, and closes the database connections. */
    @Override
    public void close() throws SQLException {
        if (sweeper != null) sweeper.shutdownNow();
        changes.close();
        store.close();
    }

    public static final class Builder {
        private final List<Object> journeys = new ArrayList<>();
        private final List<Object> candidates = new ArrayList<>();
        private final List<Object> components = new ArrayList<>();
        private final List<Object> copy = new ArrayList<>();
        private final Map<String, Guard> guards = new LinkedHashMap<>();
        private final Map<String, Service> services = new LinkedHashMap<>();
        private final Map<String, Provider> providers = new LinkedHashMap<>();
        private String databaseUrl;
        private String basePath = "";
        private String defaultLocale = "en";
        private Consumer<Map<String, Object>> analytics = event -> {};
        private Supplier<? extends Iterable<?>> coverage = List::of;
        private Duration invokeTimeout = Duration.ofSeconds(10);
        private Duration fallbackPauseMax = Duration.ofDays(30);
        private boolean sweepTimers = true;
        private boolean inspector = false;
        private Duration timerPoll = Duration.ofSeconds(1);
        private Duration retentionPoll = Duration.ofHours(1);
        private Duration sessionKeep = null;
        private boolean install = true;
        private List<SourceFile> journeySources = List.of();
        private List<SourceFile> copySources = List.of();
        private Object supportedApps = null;
        private Function<HttpServletRequest, Caller> identify = null;
        private boolean open = false;
        private Predicate<Access> access = null;
        private Predicate<HttpServletRequest> healthAccess = null;
        private BiFunction<HttpServletRequest, Session, Map<String, String>> onSignIn = null;

        private Builder() {}

        /** Journey definitions, as parsed JSON, or as {@link Source}. */
        public Builder journeys(List<?> definitions) {
            journeys.addAll(definitions);
            return this;
        }

        /**
         * Candidate versions of the journeys, at most one of each, given as they are. They are checked as
         * strictly, and get no new instances until {@link JourneyAtlas#release} gives them a share. Default none.
         */
        public Builder candidates(List<?> definitions) {
            candidates.addAll(definitions);
            return this;
        }

        /** The host design system's component schemas, as parsed JSON. Views are validated against these and nothing else. */
        public Builder components(List<?> schemas) {
            components.addAll(schemas);
            return this;
        }

        /** Copy catalogs, as parsed JSON, merged in order: a later one's key replaces an earlier one's. */
        public Builder copy(List<?> catalogs) {
            copy.addAll(catalogs);
            return this;
        }

        public Builder guard(String name, Guard guard) {
            guards.put(name, guard);
            return this;
        }

        /** Adds a guard that also reads the session that acts or reads. */
        public Builder guard(String name, SessionGuard guard) {
            return guard(name, (Guard) guard);
        }

        public Builder guards(Map<String, ? extends Guard> all) {
            guards.putAll(all);
            return this;
        }

        /** A side effect, by the name transitions use in {@code invoke}. */
        public Builder service(String name, Service service) {
            services.put(name, service);
            return this;
        }

        /** Adds a side effect that also gets the session that acts, such as one that signs it in. */
        public Builder service(String name, SessionService service) {
            return service(name, (Service) service);
        }

        public Builder services(Map<String, ? extends Service> all) {
            services.putAll(all);
            return this;
        }

        /** A context data provider, by the name states use in {@code load}. */
        public Builder provider(String name, Provider provider) {
            providers.put(name, provider);
            return this;
        }

        public Builder providers(Map<String, ? extends Provider> all) {
            providers.putAll(all);
            return this;
        }

        /** Required by {@link #build()}: Postgres, where instances live. The engine creates its tables. */
        public Builder databaseUrl(String url) {
            databaseUrl = url;
            return this;
        }

        /** The path the API is served under, such as "/journeys-api". Default "". */
        public Builder basePath(String path) {
            basePath = path.replaceAll("/+$", "");
            return this;
        }

        /** Used when no requested language is supported. Default "en". */
        public Builder defaultLocale(String locale) {
            defaultLocale = locale;
            return this;
        }

        /**
         * Turns sessions on: finds who a request comes from, or null without a valid session. See
         * "Sessions and access" in engines/README.md. Required, unless {@link #open} is called.
         */
        public Builder identify(Function<HttpServletRequest, Caller> find) {
            identify = find;
            return this;
        }

        /**
         * In place of {@link #identify}: lets anyone who can reach the API read and act on any
         * instance, as for a demo, or behind something else that decides who may. There is no
         * default: a host chooses.
         */
        public Builder open() {
            open = true;
            return this;
        }

        /** With sessions on, who may read and act on an instance. Default {@link Access#own}. */
        public Builder access(Predicate<Access> rule) {
            access = rule;
            return this;
        }

        /** With sessions on, whether a request may read the health dashboard. Default: none may. */
        public Builder healthAccess(Predicate<HttpServletRequest> rule) {
            healthAccess = rule;
            return this;
        }

        /**
         * With sessions on, called once a step that signed its session in is saved, before it is
         * answered. Returns headers to add to the answer, such as the token that replaces the
         * session's old one. Default: none.
         */
        public Builder onSignIn(BiFunction<HttpServletRequest, Session, Map<String, String>> headers) {
            onSignIn = headers;
            return this;
        }

        /** Receives one event per transition. Default: none kept. {@link JourneyFiles#ndjsonSink} writes them to a file. */
        public Builder analytics(Consumer<Map<String, Object>> sink) {
            analytics = sink;
            return this;
        }

        /** Analytics events from test runs, for the health dashboard's coverage, read on each request to it. */
        public Builder coverage(Supplier<? extends Iterable<?>> events) {
            coverage = events;
            return this;
        }

        /** How long a side effect or a provider may run. Default 10 seconds. */
        public Builder invokeTimeout(Duration timeout) {
            invokeTimeout = timeout;
            return this;
        }

        /** The longest a fallback step pauses an instance's timer. Default 30 days. */
        public Builder fallbackPauseMax(Duration max) {
            fallbackPauseMax = max;
            return this;
        }

        /**
         * Whether to serve GET /journeys/{id}/definition and POST /journeys/{id}/states/{state}/preview,
         * which show how journeys work inside. Default false.
         */
        public Builder inspector(boolean serve) {
            inspector = serve;
            return this;
        }

        /**
         * The journey files as read, for the journey editor, which edits them: see "Authoring" in
         * engines/README.md. Only with the inspector on. Default none.
         */
        public Builder journeySources(List<SourceFile> sources) {
            journeySources = List.copyOf(sources);
            return this;
        }

        /** The copy files as read, in the order of copy, for the journey editor. Default none. */
        public Builder copySources(List<SourceFile> sources) {
            copySources = List.copyOf(sources);
            return this;
        }

        /** The oldest supported apps, as design-system/supported.json holds them, for the journey editor. Default null. */
        public Builder supportedApps(Object supported) {
            supportedApps = supported;
            return this;
        }

        /** Whether this process fires due timers and removes what is past its retention. With several processes on one database, one is enough. Default true. */
        public Builder sweepTimers(boolean sweep) {
            sweepTimers = sweep;
            return this;
        }

        /** How often due timers are looked for. Default 1 second. */
        public Builder timerPoll(Duration interval) {
            timerPoll = interval;
            return this;
        }

        /** How often instances past their journey's retention are looked for. Default one hour. */
        public Builder retentionPoll(Duration interval) {
            retentionPoll = interval;
            return this;
        }

        /**
         * How long a session is kept after it started, signed in or ended, whichever is last, once no
         * instance belongs to it. Longer than a session can last, as one that is removed is forgotten.
         * Default null, for good.
         */
        public Builder sessionKeep(Duration keep) {
            sessionKeep = keep;
            return this;
        }

        /** Whether to store every journey version before serving. Default true. */
        public Builder install(boolean store) {
            install = store;
            return this;
        }

        /** Validates and compiles the journeys without a database: use it in CI. Returns every error; empty when valid. */
        public List<String> validate() {
            return compile().errors();
        }

        /**
         * A step an app cannot draw, even with every downgrade: the components it lacks after fitting, and
         * whether it is a step of the journey's candidate, not of its current version.
         */
        public record Unreachable(String journey, String state, List<String> components, boolean candidate) {}

        /**
         * The steps an app with these components, such as "Button@1", would get as a fallback, sorted by
         * journey and state. Only journeys that list the channel are checked. Hosts use it to keep a
         * journey from reaching apps that cannot draw it; the definitions must validate.
         */
        public List<Unreachable> unreachable(String channel, List<String> components) {
            Compiled c = compile();
            Map<String, java.util.Set<Integer>> app = Schemas.parseAppComponents(String.join(",", components));
            if (app == null) app = Map.of();
            List<Unreachable> out = new ArrayList<>();
            List<Journey> all = new ArrayList<>(c.journeys().values());
            all.addAll(c.candidates().values());
            all.sort(java.util.Comparator.comparing(Journey::id).thenComparing(Journey::version));
            for (Journey journey : all) {
                if (!journey.channels().contains(channel)) continue;
                for (String name : journey.states().keySet().stream().sorted().toList()) {
                    Map<String, Object> view = journey.states().get(name).view();
                    if (view == null) continue;
                    List<String> lacking = c.schemas().missing(c.schemas().fit(view, app), app);
                    if (!lacking.isEmpty()) out.add(new Unreachable(journey.id(), name, lacking, journey == c.candidates().get(journey.id())));
                }
            }
            return out;
        }

        /** The ids of the journeys that compile, sorted. */
        public List<String> journeyIds() {
            return compile().journeys().keySet().stream().sorted().toList();
        }

        private static List<String> withCandidates(Journey journey, Map<String, Journey> journeys, Map<String, Journey> all) {
            List<String> before = JourneyCompiler.linkErrors(journey, journeys);
            return JourneyCompiler.linkErrors(journey, all).stream().filter(e -> !before.contains(e)).map(e -> "with the candidates, " + e).toList();
        }

        /** Compiles definitions, by journey id, adding what is wrong with them to errors. */
        private static Map<String, Journey> read(JourneyCompiler compiler, List<Object> entries, String what, List<String> errors) {
            Map<String, Journey> compiled = new LinkedHashMap<>();
            for (int i = 0; i < entries.size(); i++) {
                Object entry = entries.get(i);
                String source = entry instanceof Source s ? s.source() : what + " #" + i;
                JourneyCompiler.Result r = compiler.compile(entry instanceof Source s ? s.definition() : entry);
                r.errors().forEach(e -> errors.add(source + ": " + e));
                if (r.journey() != null) {
                    if (compiled.containsKey(r.journey().id())) errors.add(source + ": " + what + " " + r.journey().id() + " is defined twice");
                    compiled.put(r.journey().id(), r.journey());
                }
            }
            return compiled;
        }

        record Compiled(Map<String, Journey> journeys, Map<String, Journey> candidates, Schemas schemas, Copy copy, Registry registry, List<String> errors) {}

        Compiled compile() {
            Schemas schemas = new Schemas(components);
            Copy catalog = new Copy(copy, defaultLocale);
            Registry registry = new Registry(Map.copyOf(guards), Map.copyOf(services), Map.copyOf(providers));
            JourneyCompiler compiler = new JourneyCompiler(schemas, catalog, registry);
            List<String> errors = new ArrayList<>(schemas.errors);
            errors.addAll(catalog.errors);
            Map<String, Journey> compiled = read(compiler, journeys, "journey", errors);
            Map<String, Journey> released = read(compiler, candidates, "candidate", errors);
            for (Journey journey : compiled.values()) {
                JourneyCompiler.tierErrors(journey).forEach(e -> errors.add(journey.id() + ": " + e));
                JourneyCompiler.pathErrors(journey, compiled).forEach(e -> errors.add(journey.id() + ": " + e));
                JourneyCompiler.linkErrors(journey, compiled).forEach(e -> errors.add(journey.id() + ": " + e));
            }
            for (Journey candidate : released.values()) {
                JourneyCompiler.tierErrors(candidate).forEach(e -> errors.add(candidate.id() + " candidate: " + e));
                JourneyCompiler.candidateErrors(candidate, compiled).forEach(e -> errors.add(candidate.id() + " candidate: " + e));
                JourneyCompiler.linkErrors(candidate, compiled).forEach(e -> errors.add(candidate.id() + " candidate: " + e));
            }
            if (!released.isEmpty()) {
                // Every version chooses its own, so each may lead to the candidates of others too.
                Map<String, Journey> all = new LinkedHashMap<>(compiled);
                all.putAll(released);
                compiled.values().forEach(j -> withCandidates(j, compiled, all).forEach(e -> errors.add(j.id() + ": " + e)));
                released.values().forEach(j -> withCandidates(j, compiled, all).forEach(e -> errors.add(j.id() + " candidate: " + e)));
            }
            return new Compiled(compiled, released, schemas, catalog, registry, errors);
        }

        /** Validates the journeys, prepares the database and starts the timer sweeper. */
        public JourneyAtlas build() throws SQLException {
            if (identify == null && !open) {
                throw new IllegalStateException("choose who may reach an instance: call identify, which turns sessions on, or open() to let anyone;"
                        + " see \"Sessions and access\" in engines/README.md");
            }
            if (identify != null && open) throw new IllegalStateException("call either identify or open(), not both");
            Compiled c = compile();
            if (!c.errors().isEmpty()) throw new JourneyValidationException(c.errors());
            if (databaseUrl == null) throw new IllegalStateException("databaseUrl is required");
            if (identify == null && (access != null || healthAccess != null || onSignIn != null)) {
                throw new IllegalStateException("access, healthAccess and onSignIn need identify, which turns sessions on");
            }
            Store store = new Store(databaseUrl);
            if (install) {
                List<Journey> versions = new ArrayList<>(c.journeys().values());
                versions.addAll(c.candidates().values());
                for (Journey j : versions) {
                    if (store.saveDefinition(j.id(), j.version(), Json.write(j.raw()))) {
                        log.warn("{} v{} changed without a version bump; running instances now use the new definition", j.id(), j.version());
                    }
                }
            }
            Engine engine = new Engine(c.journeys(), c.candidates(), store, c.schemas(), c.copy(), c.registry(),
                    new Engine.Options(invokeTimeout.toMillis(), basePath, defaultLocale, analytics, coverage, inspector, fallbackPauseMax.toMillis(),
                            identify, access == null ? Access::own : access, healthAccess == null ? req -> false : healthAccess,
                            onSignIn == null ? (req, session) -> Map.of() : onSignIn));
            Changes changes = new Changes(store);
            ScheduledExecutorService sweeper = null;
            if (sweepTimers) {
                java.util.concurrent.atomic.AtomicLong retainAt = new java.util.concurrent.atomic.AtomicLong();
                sweeper = Executors.newSingleThreadScheduledExecutor(r -> Thread.ofPlatform().daemon().name("timer-sweeper").unstarted(r));
                sweeper.scheduleWithFixedDelay(() -> {
                    try {
                        engine.sweep();
                    } catch (Exception e) {
                        log.error("timer sweep failed", e);
                    }
                    if (System.currentTimeMillis() < retainAt.get()) return;
                    retainAt.set(System.currentTimeMillis() + retentionPoll.toMillis());
                    try {
                        if (engine.retain(sessionKeep == null ? null : sessionKeep.toMillis())) retainAt.set(0);
                    } catch (Exception e) {
                        log.error("removing what is past its retention failed", e);
                    }
                }, timerPoll.toMillis(), timerPoll.toMillis(), TimeUnit.MILLISECONDS);
            }
            Authoring authoring = new Authoring(c.journeys(), c.schemas(), c.registry(), components, copy, defaultLocale,
                    journeySources, copySources, supportedApps);
            return new JourneyAtlas(engine, store, changes, sweeper, authoring);
        }
    }
}
