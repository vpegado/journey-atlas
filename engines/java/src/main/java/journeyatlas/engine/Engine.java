package journeyatlas.engine;

import jakarta.servlet.http.HttpServletRequest;
import java.security.SecureRandom;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.BiFunction;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * The journey interpreter: the transition rules, timers, representations and analytics. Events on
 * one instance apply one at a time, under a lock striped by instance id.
 */
final class Engine {
    private static final Logger log = LoggerFactory.getLogger(Engine.class);
    private static final Pattern DATE = Pattern.compile("^\\d{4}-\\d{2}-\\d{2}$");
    private static final SecureRandom RANDOM = new SecureRandom();

    /** What a host sets besides its definitions. */
    record Options(
            long invokeTimeoutMs,
            String basePath,
            String defaultLocale,
            Consumer<Map<String, Object>> analytics,
            Supplier<? extends Iterable<?>> coverage,
            /** Whether the definition and preview endpoints are served. */
            boolean inspector,
            /** The longest a fallback step pauses an instance's timer. */
            long fallbackPauseMaxMs,
            /** Finds who a request comes from; null when sessions are off. */
            Function<HttpServletRequest, Caller> identify,
            /** Who may read and act on an instance, with sessions on. */
            Predicate<Access> access,
            /** Whether a request may read the health dashboard, with sessions on. */
            Predicate<HttpServletRequest> healthAccess,
            /** Gives headers to add to the answer of a step that signed its session in. */
            BiFunction<HttpServletRequest, Session, Map<String, String>> onSignIn) {}

    /** An instance after an event, and the session that acted as the event left it: null once it has ended. */
    record Stepped(Instance instance, Session session) {}

    /** Who and what a transition is recorded with, and the user it signs its session in as, if it does. */
    record Who(String channel, String client, String actor, String user) {
        Who(String channel, String client, String actor) {
            this(channel, client, actor, null);
        }
    }

    /**
     * Who a new instance is for, which decides the version it starts on while its journey has a candidate:
     * the host's own key, the user, the session, and the instance that leads to it, whose key it then has
     * too. Each may be null.
     */
    record ReleasedTo(String key, String user, String session, String from) {}

    private static final Who SYSTEM = new Who("system", null, "system");

    final Map<String, Journey> journeys;
    /** The candidate versions beside them, by the journey's id. */
    final Map<String, Journey> candidates;
    final Options options;
    final Store store;
    private final Schemas schemas;
    private final Copy copy;
    private final Registry registry;
    private final Map<String, Journey> pinned = new ConcurrentHashMap<>();
    private final Object[] stripes = new Object[64];
    private static final ExecutorService SERVICE_THREADS = Executors.newVirtualThreadPerTaskExecutor();

    Engine(Map<String, Journey> journeys, Map<String, Journey> candidates, Store store, Schemas schemas, Copy copy, Registry registry, Options options) {
        this.journeys = journeys;
        this.candidates = candidates;
        this.store = store;
        this.schemas = schemas;
        this.copy = copy;
        this.registry = registry;
        this.options = options;
        for (int i = 0; i < stripes.length; i++) stripes[i] = new Object();
    }

    private Object lockFor(String id) {
        return stripes[Math.floorMod(id.hashCode(), stripes.length)];
    }

    /** The id of the journey an address names, by its id or its path; what it was given when neither matches. */
    String journeyIdFor(String idOrPath) {
        if (journeys.containsKey(idOrPath)) return idOrPath;
        for (Journey j : journeys.values()) if (j.path().equals(idOrPath)) return j.id();
        return idOrPath;
    }

    Journey journey(String id) {
        Journey j = journeys.get(id);
        if (j == null) throw new Problem(404, "not-found", "Journey not found", "No journey \"" + id + "\"");
        return j;
    }

    /** A version of a journey: its current one for null. Throws 404 for one that was never loaded. */
    Journey journeyVersion(String id, Integer version) throws SQLException {
        Journey current = journey(id);
        if (version == null || version == current.version()) return current;
        if (loaded(id, version) == null && store.definitionBody(id, version) == null) {
            throw new Problem(404, "not-found", "Journey not found", "No version " + version + " of " + id);
        }
        return definitionFor(id, version);
    }

    /** The current version or the candidate, when it is that one; otherwise null. */
    private Journey loaded(String id, int version) {
        for (Map<String, Journey> of : List.of(journeys, candidates)) {
            Journey j = of.get(id);
            if (j != null && j.version() == version) return j;
        }
        return null;
    }

    /** The definition an instance runs on: a loaded file if its version matches, else the stored copy. */
    Journey definitionFor(Instance instance) {
        return definitionFor(instance.journey(), instance.version());
    }

    private Journey definitionFor(String id, int version) {
        Journey loaded = loaded(id, version);
        if (loaded != null) return loaded;
        return pinned.computeIfAbsent(id + "@" + version, key -> {
            try {
                String body = store.definitionBody(id, version);
                if (body == null) throw new IllegalStateException("definition " + key + " is missing from the database");
                JourneyCompiler.Result r = new JourneyCompiler(schemas, copy, registry).compile(Json.parse(body));
                if (r.journey() == null) {
                    throw new IllegalStateException("stored definition " + key + " no longer validates: " + String.join("; ", r.errors()));
                }
                return r.journey();
            } catch (SQLException e) {
                throw new IllegalStateException(e);
            }
        });
    }

    /**
     * The version of a journey a new instance starts on: its candidate for the share of keys it is released
     * to, otherwise the current one. The key is the host's own, or that of the instance that leads to this
     * one, or else the user, or the session. Without any of them it is left to chance.
     */
    Journey choose(String journeyId, ReleasedTo to) throws SQLException {
        if (to.key() != null && to.key().isEmpty()) throw new IllegalArgumentException("a key is text, or null");
        Journey current = journey(journeyId);
        Journey candidate = candidates.get(journeyId);
        if (candidate == null) return current;
        Store.Choice known = store.choice(journeyId, candidate.version(), to.from(), to.session());
        String by = java.util.stream.Stream.of(to.key(), known.key(), to.user(), known.user(), to.session())
                .filter(java.util.Objects::nonNull).findFirst().orElseGet(Engine::randomId);
        return Releases.takesCandidate(journeyId, candidate.version(), by, known.share()) ? candidate : current;
    }

    /** Changes the share of a journey's candidate: see JourneyAtlas.release. */
    Release release(String journeyId, double share, String by, String reason) throws SQLException {
        int stored = Releases.storedShare(share);
        if (by == null || by.isBlank()) throw new IllegalArgumentException("a change to a share needs by, as text");
        if (reason == null || reason.isBlank()) throw new IllegalArgumentException("a change to a share needs reason, as text");
        Journey candidate = candidates.get(journey(journeyId).id());
        if (candidate == null) throw new IllegalArgumentException(journeyId + " has no candidate");
        store.addShare(journeyId, candidate.version(), stored, by, reason, Instant.ofEpochMilli(System.currentTimeMillis()).toString());
        return releaseOf(candidate);
    }

    /** The candidates loaded, with the share each has and how it came to it, by journey. */
    List<Release> releases() throws SQLException {
        List<Release> out = new ArrayList<>();
        for (String id : candidates.keySet().stream().sorted().toList()) out.add(releaseOf(candidates.get(id)));
        return out;
    }

    private Release releaseOf(Journey candidate) throws SQLException {
        List<Release.Change> changes = store.shares(candidate.id(), candidate.version());
        return new Release(candidate.id(), journey(candidate.id()).version(), candidate.version(), changes.isEmpty() ? 0 : changes.getFirst().share(), changes);
    }

    private static String randomId() {
        byte[] bytes = new byte[8];
        RANDOM.nextBytes(bytes);
        return HexFormat.of().formatHex(bytes);
    }

    Instance start(String journeyId, Object initialContext, String channel) throws SQLException {
        return start(journeyId, initialContext, channel, null);
    }

    Instance start(String journeyId, Object initialContext, String channel, String client) throws SQLException {
        return start(journeyId, initialContext, new Who(channel, client, null), null, null);
    }

    /** As above, called by the instance {@code caller} if not null, and belonging to a session that openSession has stored, if any. */
    Instance start(String journeyId, Object initialContext, Who who, Instance.Ref caller, String session) throws SQLException {
        ReleasedTo to = new ReleasedTo(null, null, session, null);
        return start(choose(journeyId, to), initialContext, who, caller, to);
    }

    /** Starts an instance on the version {@link #choose} chose for {@code to}, whose session it belongs to, if any. */
    Instance start(Journey journey, Object initialContext, Who who, Instance.Ref caller, ReleasedTo to) throws SQLException {
        Object ctx = initialContext;
        Map<String, Object> context = checkContext(journey, ctx, "initial context");
        Arrival arrived = arrive(journey, journey.initial(), context);
        long now = System.currentTimeMillis();
        String at = Instant.ofEpochMilli(now).toString();
        Journey.State initial = journey.states().get(arrived.state());
        Journey.Timer timer = timerFor(journey, arrived.state());
        Instance instance = new Instance(randomId(), journey.id(), journey.version(), arrived.state(),
                arrived.context(), 1, initial.fin(), initial.outcome(), timer == null ? null : timer.event(),
                timer == null ? null : now + timer.after(), null, null, null, null, caller, to.session());
        Store.Entry entry = new Store.Entry("start", null, instance.state(), who.channel(), who.client(), who.actor(), at);
        store.insert(instance, entry, to.key(), to.from());
        emit(journey, instance, entry);
        return instance;
    }

    Instance get(String journeyId, String id) throws SQLException {
        Instance instance = store.get(id);
        if (instance == null || !instance.journey().equals(journeyId)) {
            throw noInstance(journeyId, id);
        }
        return instance;
    }

    /** The answer for an instance that does not exist, and for one the caller may not see, so neither tells the other apart. */
    private static Problem noInstance(String journeyId, String id) {
        return new Problem(404, "not-found", "Instance not found", "No instance \"" + id + "\" of " + journeyId);
    }

    /** The answer to a request whose session is missing, has ended or is someone else's. */
    static Problem noSession() {
        return new Problem(401, "no-session", "No session", "The request has no valid session");
    }

    /**
     * Stores a caller's session, if it is new, so instances can be started in it. Refuses one that has
     * ended or belongs to another user with 401.
     */
    Session openSession(Caller caller) throws SQLException {
        return recognise(caller, store.access(caller.session(), null).session(), true);
    }

    /** The session a history entry says acted, if it still can. */
    private Session sessionOf(String actor) throws SQLException {
        if (actor == null || actor.equals(SYSTEM.actor())) return null;
        Store.StoredSession s = store.access(actor, null).session();
        return s == null || s.ended() ? null : new Session(actor, s.user(), s.signedInAt(), s.level());
    }

    /**
     * Checks that a caller may read an instance or fire an event on it. Throws 401 when their session
     * has ended or belongs to another user, and otherwise the same 404 for an instance they may not see
     * as for one that does not exist. get, fire and history do not check: the controller calls this first.
     * Returns the session.
     */
    Session authorize(Caller caller, String journeyId, String id, Access.Action action) throws SQLException {
        Store.Seen seen = store.access(caller.session(), id);
        Session known = recognise(caller, seen.session(), false);
        Access.Target instance = seen.instance();
        if (instance == null || !instance.journey().equals(journeyId) || !options.access().test(new Access(action, new Caller(known.id(), known.user()), instance))) {
            throw noInstance(journeyId, id);
        }
        return known;
    }

    /**
     * The caller with the user their session has, which is kept once set. A session is stored when it
     * first starts an instance, so one that has only looked leaves nothing behind.
     */
    private Session recognise(Caller caller, Store.StoredSession stored, boolean save) throws SQLException {
        Store.StoredSession session = stored;
        if (stored == null ? save : !stored.ended() && stored.user() == null && caller.user() != null) {
            session = store.saveSession(caller.session(), caller.user(), Instant.now().toString());
        }
        if (session == null) return new Session(caller.session(), caller.user(), null, null);
        if (session.ended() || (caller.user() != null && !caller.user().equals(session.user()))) throw noSession();
        return new Session(caller.session(), session.user(), session.signedInAt(), session.level());
    }

    List<Map<String, Object>> history(String journeyId, String id) throws SQLException {
        get(journeyId, id);
        return store.history(id);
    }

    Instance fire(String journeyId, String id, String event, Object body, String ifMatch, String channel) throws SQLException {
        return fire(journeyId, id, event, body, ifMatch, channel, null);
    }

    Instance fire(String journeyId, String id, String event, Object body, String ifMatch, String channel, String client)
            throws SQLException {
        return fire(journeyId, id, event, body, ifMatch, new Who(channel, client, null), null).instance();
    }

    /** Fires an event as {@code session}, null with sessions off, and returns it as the event left it, to draw the next step for. */
    Stepped fire(String journeyId, String id, String event, Object body, String ifMatch, Who who, Session session) throws SQLException {
        Stepped stepped = apply(journeyId, id, event, body, ifMatch, who, session);
        Instance saved = stepped.instance();
        settleCalls(saved);
        // A called journey that ended at once has already moved this instance on.
        return saved.call() == null ? stepped : new Stepped(get(journeyId, id), stepped.session());
    }

    /** The most callers one event moves on; the sweeper takes the rest. */
    private static final int MAX_RETURNS = 16;

    /**
     * After a saved transition: when the instance ended and was called, its caller goes on; when it called
     * a journey that ended as it started, it goes on itself. That can end a caller that was called too, and
     * so on. A caller that cannot go on now is tried again by the sweeper. Never call it holding an
     * instance's lock: it takes the caller's.
     */
    private void settleCalls(Instance instance) {
        try {
            Instance at = instance;
            for (int i = 0; at != null && i < MAX_RETURNS; i++) {
                Instance called = at.call() == null ? at : store.get(at.call().id());
                if (called == null || !called.fin() || called.caller() == null) return;
                at = returnTo(called.caller(), called);
            }
        } catch (RuntimeException | SQLException e) {
            log.error("the caller of instance {} did not go on: {}", instance.id(), e.getMessage());
        }
    }

    /** Moves a caller on by the outcome of the instance it called; null when it no longer waits for that one, as when its timer moved it. */
    private Instance returnTo(Instance.Ref caller, Instance called) throws SQLException {
        Map<String, Object> ended = store.history(called.id()).getLast();
        Session session = sessionOf((String) ended.get("actor"));
        synchronized (lockFor(caller.id())) {
            Instance instance = store.get(caller.id());
            if (instance == null || instance.fin() || instance.call() == null || !instance.call().id().equals(called.id())) return null;
            Journey journey = definitionFor(instance);
            Journey.Call call = journey.states().get(instance.state()).call();
            Journey.Return taken = called.outcome() == null ? null : call.on().get(called.outcome());
            if (taken == null) taken = new Journey.Return(call.onError(), Map.of());
            Map<String, Object> context = copyPaths(taken.context(), called.context(), Json.obj(Json.deepCopy(instance.context())));
            Arrival arrived = arrive(journey, decide(journey, taken.target(), context, session), context);
            return commit(journey, instance, "return:" + called.outcome(), arrived.state(), arrived.context(),
                    new Who((String) ended.get("channel"), (String) ended.get("client"), (String) ended.get("actor")), null);
        }
    }

    private Stepped apply(String journeyId, String id, String event, Object body, String ifMatch, Who who, Session session) throws SQLException {
        journey(journeyId);
        synchronized (lockFor(id)) {
            Instance instance = get(journeyId, id);
            Journey journey = definitionFor(instance);
            if (instance.fin()) {
                throw new Problem(409, "journey-finished", "Journey finished", "The instance ended in \"" + instance.state() + "\"");
            }
            if (ifMatch != null && !etagMatches(ifMatch, instance.etag())) throw new Problem.PreconditionFailed(instance);

            Journey.State state = journey.states().get(instance.state());
            // An instance waiting for a journey it called takes no events: that journey does.
            Journey.Transition tr = state.call() != null ? null : state.on().getOrDefault(event, journey.anyEvents().get(event));
            if (tr == null) {
                throw new Problem(409, "event-not-allowed", "Event not allowed",
                        "\"" + event + "\" is not allowed in \"" + instance.state() + "\"");
            }
            if (!(body instanceof Map)) throw new Problem(400, "bad-request", "Bad request", "The event body must be a JSON object");

            // Inputs: only the current step's fields, of the right type, required ones non-empty unless
            // the transition says otherwise, as a way out of the step such as Back does.
            Map<String, Schemas.Input> inputs = new LinkedHashMap<>();
            state.inputs().forEach(i -> inputs.put(i.bind(), i));
            List<Map<String, Object>> errors = new ArrayList<>();
            Map<String, Object> candidate = Json.obj(Json.deepCopy(instance.context()));
            Json.obj(body).forEach((field, value) -> {
                Schemas.Input input = inputs.get(field);
                String problem = input == null ? "is not a field of this step" : checkInput(input.type(), value);
                if (problem != null) errors.add(fieldError(field, problem));
                else Json.setPath(candidate, field, Json.deepCopy(value));
            });
            for (Schemas.Input input : tr.checkRequired() ? state.inputs() : List.<Schemas.Input>of()) {
                boolean reported = errors.stream().anyMatch(e -> e.get("field").equals(input.bind()));
                if (input.required() && !reported && Json.isBlank(Json.getPath(candidate, input.bind()))) {
                    errors.add(fieldError(input.bind(), "is required"));
                }
            }
            if (!errors.isEmpty()) {
                throw new Problem(422, "invalid-input", "Invalid input", "Some fields are not valid", Map.of("errors", errors));
            }

            if (!guardPasses(tr, candidate, session)) {
                throw new Problem(422, "guard-failed", "Guard failed",
                        "\"" + tr.guard() + "\" does not hold, so \"" + event + "\" cannot happen", Map.of("guard", tr.guard()));
            }

            Map<String, Object> context = candidate;
            String target = tr.target();
            Session after = session;
            Store.SessionChange change = null;
            if (tr.invoke() != null) {
                Service service = registry.services().get(tr.invoke());
                ActingSession acting = session == null ? null : new ActingSession(session);
                try {
                    Map<String, Object> result = call(ctx -> service.call(ctx, acting), Json.obj(Json.deepCopy(candidate)));
                    if (result != null) context = Json.obj(Json.deepCopy(Json.deepMerge(candidate, result)));
                    change = acting == null ? null : acting.change();
                    if (change != null) after = change.end() ? null : change.session();
                } catch (ServiceException e) {
                    if (tr.onError() == null) {
                        throw new Problem(502, "invoke-failed", "Side effect failed", tr.invoke() + ": " + e.getMessage());
                    }
                    target = tr.onError();
                }
            }
            Arrival arrived = arrive(journey, decide(journey, target, context, after), context);
            boolean signsIn = change != null && change.signIn() && change.session().id().equals(instance.session());
            Who as = signsIn ? new Who(who.channel(), who.client(), who.actor(), change.session().user()) : who;
            try {
                return new Stepped(commit(journey, instance, event, arrived.state(), arrived.context(), as, change), after);
            } catch (Store.SessionTaken e) {
                throw noSession();
            }
        }
    }

    private interface Call {
        Map<String, Object> call(Map<String, Object> context) throws Exception;
    }

    /**
     * Runs a side effect or a provider on a virtual thread. Anything it throws fails it, as a
     * ServiceException. If it has not answered within invokeTimeoutMs it has failed too, and its
     * thread is interrupted.
     */
    private Map<String, Object> call(Call fn, Map<String, Object> context) {
        Future<Map<String, Object>> call = SERVICE_THREADS.submit(() -> fn.call(context));
        try {
            return call.get(options.invokeTimeoutMs(), TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            call.cancel(true);
            throw new ServiceException("did not answer within " + options.invokeTimeoutMs() + " ms");
        } catch (ExecutionException e) {
            Throwable cause = e.getCause();
            if (cause instanceof ServiceException s) throw s;
            throw new ServiceException(cause.getMessage() == null ? cause.toString() : cause.getMessage(), cause);
        } catch (InterruptedException e) {
            call.cancel(true);
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }

    record Arrival(String state, Map<String, Object> context) {}

    /**
     * Runs the providers of the state the instance comes to rest in, in order, each on the context
     * the previous ones left. If one fails, the instance goes to the state's onLoadError instead,
     * with none of what the providers returned; without one, the transition fails.
     */
    private Arrival arrive(Journey journey, String name, Map<String, Object> context) {
        Journey.State state = journey.states().get(name);
        Map<String, Object> loaded = context;
        for (String provider : state.load()) {
            try {
                Map<String, Object> result = call(registry.providers().get(provider)::call, Json.obj(Json.deepCopy(loaded)));
                if (result != null) loaded = Json.obj(Json.deepCopy(Json.deepMerge(loaded, result)));
            } catch (ServiceException e) {
                if (state.onLoadError() != null) return new Arrival(state.onLoadError(), context);
                throw new Problem(502, "invoke-failed", "Data provider failed", provider + ": " + e.getMessage());
            }
        }
        return new Arrival(name, loaded);
    }

    private static Map<String, Object> fieldError(String field, String message) {
        Map<String, Object> e = new LinkedHashMap<>();
        e.put("field", field);
        e.put("message", message);
        return e;
    }

    private static String checkInput(String type, Object value) {
        return switch (type) {
            case "string" -> value instanceof String ? null : "must be a string";
            case "number" -> value instanceof Number ? null : "must be a number";
            case "array" -> value instanceof List ? null : "must be an array";
            case "date" -> {
                boolean ok = false;
                if (value instanceof String s && DATE.matcher(s).matches()) {
                    try {
                        java.time.LocalDate.parse(s);
                        ok = true;
                    } catch (java.time.format.DateTimeParseException e) {
                        ok = false;
                    }
                }
                yield ok ? null : "must be a date (YYYY-MM-DD)";
            }
            default -> "has unknown input type \"" + type + "\"";
        };
    }

    /** From a decision state, follows "always" to the state the instance rests in. Validation rules out loops. */
    private String decide(Journey journey, String target, Map<String, Object> context, Session session) {
        String name = target;
        while (journey.states().get(name).always() != null) {
            name = journey.states().get(name).always().stream()
                    .filter(t -> guardPasses(t, context, session))
                    .findFirst()
                    .orElseThrow()
                    .target();
        }
        return name;
    }

    /** The session is the one that acts or reads; null with sessions off, for a timer and in previews. */
    private boolean guardPasses(Journey.Transition tr, Map<String, Object> ctx, Session session) {
        return tr.guard() == null || registry.guards().get(tr.guard()).test(ctx, session);
    }

    private Instance commit(Journey journey, Instance instance, String event, String arrivedIn, Map<String, Object> context,
            Who who, Store.SessionChange change) throws SQLException {
        long now = System.currentTimeMillis();
        String at = Instant.ofEpochMilli(now).toString();
        Journey.Call calls = journey.states().get(arrivedIn).call();
        Instance.Ref call = calls == null ? null : startCall(journey, instance, calls, context, who);
        String target = calls != null && call == null ? calls.onError() : arrivedIn;
        Journey.State targetState = journey.states().get(target);
        Journey.Timer timer = timerFor(journey, target);
        // An instance that was called goes back to its caller instead of on.
        Instance.Ref next = targetState.then() != null && instance.caller() == null ? startNext(journey, instance, targetState.then(), context, who) : instance.next();
        Instance updated = new Instance(instance.id(), instance.journey(), instance.version(), target, context,
                instance.etag() + 1, targetState.fin(), targetState.outcome(), timer == null ? null : timer.event(),
                timer == null ? null : now + timer.after(), null, null, next, call, instance.caller(), instance.session());
        Store.Entry entry = new Store.Entry(event, instance.state(), target, who.channel(), who.client(), who.actor(), at);
        if (!store.update(updated, instance.etag(), entry, change)) {
            Instance current = store.get(instance.id());
            if (current != null) throw new Problem.PreconditionFailed(current);
            // It was erased, or its retention took it, since it was read. What this step started goes too.
            if (call != null) erase(new Store.ErasureTarget(call.id(), null, null));
            if (next != null && next != instance.next()) erase(new Store.ErasureTarget(next.id(), null, null));
            throw noInstance(instance.journey(), instance.id());
        }
        emit(journey, updated, entry);
        return updated;
    }

    /**
     * Starts the journey a final state goes on to, with its initial context taken from this one's,
     * before the transition that ends here is saved; it runs under the instance's lock, so once.
     * When it cannot start, the instance still ends, without a next one, and the reason is logged.
     */
    private Instance.Ref startNext(Journey journey, Instance from, Journey.Then then, Map<String, Object> context, Who who) {
        try {
            ReleasedTo to = new ReleasedTo(null, who.user(), from.session(), from.id());
            Instance next = start(choose(then.journey(), to), copyPaths(then.context(), context, new LinkedHashMap<>()), who, null, to);
            return new Instance.Ref(next.journey(), next.id());
        } catch (RuntimeException | SQLException e) {
            log.error("{} could not go on to {}: {}", journey.id(), then.journey(), e.getMessage());
            return null;
        }
    }

    /** Starts the journey a call state calls, before the caller's transition is saved, as startNext does; null when it cannot start. */
    private Instance.Ref startCall(Journey journey, Instance caller, Journey.Call call, Map<String, Object> context, Who who) {
        try {
            ReleasedTo to = new ReleasedTo(null, who.user(), caller.session(), caller.id());
            Instance called = start(choose(call.journey(), to), copyPaths(call.context(), context, new LinkedHashMap<>()), who,
                    new Instance.Ref(caller.journey(), caller.id()), to);
            return new Instance.Ref(called.journey(), called.id());
        } catch (RuntimeException | SQLException e) {
            log.error("{} could not call {}: {}", journey.id(), call.journey(), e.getMessage());
            return null;
        }
    }

    /** Copies the values at paths of one context to paths of another, to → from, leaving out those with none. */
    private static Map<String, Object> copyPaths(Map<String, String> mapping, Map<String, Object> from, Map<String, Object> into) {
        mapping.entrySet().stream().sorted(Map.Entry.comparingByKey()).forEach(m -> {
            Object value = Json.getPath(from, m.getValue());
            if (value != null) Json.setPath(into, m.getKey(), Json.deepCopy(value));
        });
        return into;
    }

    private static Journey.Timer timerFor(Journey journey, String stateName) {
        if (journey.states().get(stateName).fin()) return null;
        return journey.timers().stream().min((a, b) -> Long.compare(a.after(), b.after())).orElse(null);
    }

    /** The most instances of a journey deleted, or redacted, at once. */
    private static final int RETENTION_BATCH = 500;

    /**
     * Deletes or redacts the instances whose journeys' retention says it is time, a batch of each at a
     * time so timers are not held up, and moves on the callers of those that were still running. True
     * when there may be more to do now. Also removes sessions no instance belongs to, once nothing has
     * happened to them for sessionKeepMs, unless it is null.
     */
    boolean retain(Long sessionKeepMs) throws SQLException {
        long now = System.currentTimeMillis();
        boolean more = false;
        List<Journey> loaded = new ArrayList<>(journeys.values());
        loaded.addAll(candidates.values());
        for (Journey journey : loaded) {
            if (journey.retention() == null) continue;
            more |= retain(journey, journey.retention().finished(), false, now);
            more |= retain(journey, journey.retention().abandoned(), true, now);
        }
        more |= eraseDue(now);
        leaveLostCalls();
        if (sessionKeepMs != null) store.removeSessions(now - sessionKeepMs);
        return more;
    }

    private boolean retain(Journey journey, Retention.Rule rule, boolean abandoned, long now) throws SQLException {
        String before = Instant.ofEpochMilli(now - rule.after()).toString();
        // A candidate's own rules apply to the instances on it, and the current version's to all others.
        Journey candidate = candidates.get(journey.id());
        Store.OnVersion of = new Store.OnVersion(candidate == null ? null : candidate.version(), journey == candidate);
        if (!rule.redact()) return store.remove(journey.id(), abandoned, before, now, RETENTION_BATCH, of) == RETENTION_BATCH;
        int done = 0;
        for (Store.Expired i : store.expired(journey.id(), abandoned, before, now, RETENTION_BATCH, of)) {
            try {
                // What the version the instance runs on marks goes, and what the current one does.
                List<Marks.Mark> marks = new ArrayList<>(definitionFor(journey.id(), i.version()).marks());
                marks.addAll(journey.marks());
                if (store.redact(i.id(), i.etag(), Marks.redacted(i.context(), marks), Instant.ofEpochMilli(now).toString())) done++;
            } catch (RuntimeException e) {
                log.error("instance {} was not redacted: {}", i.id(), e.getMessage());
            }
        }
        return done == RETENTION_BATCH;
    }

    // One caller that fails is tried again the next time, and does not keep the others waiting.
    private void leaveLostCalls() throws SQLException {
        for (String id : store.lostCalls()) {
            try {
                Instance saved = leaveCall(id);
                if (saved != null) settleCalls(saved);
            } catch (RuntimeException | SQLException e) {
                log.error("instance {} did not go on without the one it called: {}", id, e.getMessage());
            }
        }
    }

    /** Erases a person's data on request: see JourneyAtlas.eraseUser. */
    Erasure erase(Store.ErasureTarget target) throws SQLException {
        String given = target.user() != null ? target.user() : target.session() != null ? target.session() : target.instance();
        if (given == null || given.isEmpty()) throw new IllegalArgumentException("erasing takes a user, a session or an instance");
        long now = System.currentTimeMillis();
        String at = Instant.ofEpochMilli(now).toString();
        if (target.instance() == null) store.requestSessionErasure(target.session(), target.user(), at);
        Erasure report = eraseLinked(List.of(target), now);
        store.forgetSessions(at);
        leaveLostCalls();
        return report;
    }

    // Looks again after each round, for what was started or moved on in the meantime.
    private Erasure eraseLinked(List<Store.ErasureTarget> first, long now) throws SQLException {
        int erased = 0;
        Map<String, Erasure.Postponed> postponed = new LinkedHashMap<>();
        var targets = new java.util.ArrayDeque<>(first);
        while (!targets.isEmpty()) {
            Map<String, List<Store.ToErase>> found = new LinkedHashMap<>();
            for (Store.ToErase i : store.requestErasure(targets.peek(), Instant.ofEpochMilli(now).toString())) {
                if (!postponed.containsKey(i.id())) found.computeIfAbsent(i.journey() + "@" + i.version(), k -> new ArrayList<>()).add(i);
            }
            if (found.isEmpty()) targets.remove();
            for (List<Store.ToErase> group : found.values()) {
                try {
                    Store.Erased done = eraseGroup(group, now, postponed);
                    erased += done.count();
                    for (String id : done.linked()) targets.add(new Store.ErasureTarget(id, null, null));
                } catch (RuntimeException e) {
                    logNotErased(group.getFirst(), e);
                    for (Store.ToErase i : group) postponed.put(i.id(), new Erasure.Postponed(i.journey(), i.id(), null, "the journey could not be read"));
                }
            }
        }
        return new Erasure(erased, List.copyOf(postponed.values()));
    }

    // Instances of one journey and version: those that need not be kept any more go, and the others are added to postponed.
    private Store.Erased eraseGroup(List<Store.ToErase> group, long now, Map<String, Erasure.Postponed> postponed) throws SQLException {
        Retention.Keep keep = keepOf(group.getFirst());
        List<String> due = new ArrayList<>();
        for (Store.ToErase i : group) {
            long until = Instant.parse(i.updatedAt()).toEpochMilli() + (keep == null ? 0 : keep.ms());
            if (keep == null || !i.finished() || until < now) due.add(i.id());
            else postponed.put(i.id(), new Erasure.Postponed(i.journey(), i.id(), Instant.ofEpochMilli(until).toString(), keep.reason()));
        }
        if (due.isEmpty()) return new Store.Erased(0, List.of());
        return store.erase(due, keep == null ? null : Instant.ofEpochMilli(now - keep.ms()).toString(), Instant.ofEpochMilli(now).toString());
    }

    // As for the rest of retention, the journey as loaded now decides, a candidate for the instances on it;
    // one no longer loaded still does for its own.
    private Retention.Keep keepOf(Store.ToErase i) {
        Journey loaded = loaded(i.journey(), i.version());
        if (loaded == null) loaded = journeys.get(i.journey());
        Retention retention = (loaded != null ? loaded : definitionFor(i.journey(), i.version())).retention();
        return retention == null ? null : retention.keep();
    }

    // The erasures that were postponed, or cut short, and can be done now. True when there may be more.
    private boolean eraseDue(long now) throws SQLException {
        boolean more = false;
        for (Store.ToErase of : store.erasureJourneys()) {
            try {
                Retention.Keep keep = keepOf(of);
                List<Store.ToErase> due = store.dueErasures(of, keep == null ? null : Instant.ofEpochMilli(now - keep.ms()).toString(), RETENTION_BATCH);
                if (due.isEmpty()) continue;
                List<String> linked = eraseGroup(due, now, new LinkedHashMap<>()).linked();
                eraseLinked(linked.stream().map(id -> new Store.ErasureTarget(id, null, null)).toList(), now);
                more |= due.size() == RETENTION_BATCH;
            } catch (RuntimeException e) {
                logNotErased(of, e);
            }
        }
        store.forgetSessions(Instant.ofEpochMilli(now).toString());
        return more;
    }

    private static void logNotErased(Store.ToErase of, Exception e) {
        log.error("instances of {}@{} were not erased: {}", of.journey(), of.version(), e.getMessage());
    }

    /** Moves a caller on to its call's onError when the instance it waits for is gone; null when it is not, or no longer waits. */
    private Instance leaveCall(String id) throws SQLException {
        synchronized (lockFor(id)) {
            Instance instance = store.get(id);
            if (instance == null || instance.fin() || instance.call() == null || store.get(instance.call().id()) != null) return null;
            Journey journey = definitionFor(instance);
            String onError = journey.states().get(instance.state()).call().onError();
            return commit(journey, instance, "return:removed", onError, instance.context(), SYSTEM, null);
        }
    }

    /** Fires every due timer. Called by the sweeper. */
    void sweep() throws SQLException {
        long now = System.currentTimeMillis();
        for (String id : store.dueTimers(now)) {
            synchronized (lockFor(id)) {
                Instance instance = store.get(id);
                if (instance == null || instance.fin() || instance.timerDue() == null || instance.timerDue() > now) continue;
                Journey journey = definitionFor(instance);
                journey.timers().stream()
                        .filter(t -> t.event().equals(instance.timerEvent()))
                        .findFirst()
                        .ifPresent(t -> {
                            try {
                                Arrival arrived = arrive(journey, decide(journey, t.target(), instance.context(), null), instance.context());
                                commit(journey, instance, t.event(), arrived.state(), arrived.context(), SYSTEM, null);
                            } catch (SQLException e) {
                                throw new IllegalStateException(e);
                            } catch (Problem.PreconditionFailed e) {
                                // An event got there first; the next sweep sees the new deadline.
                            } catch (Problem e) {
                                // Its providers failed: the timer stays due, and is tried again at the next sweep.
                                log.error("the timer of instance {} did not fire: {}", id, e.getMessage());
                            }
                        });
            }
        }
        // Callers not yet moved on: a timer above ended the instance they called, or an earlier try
        // failed, as when a provider did or its process stopped in between.
        for (String id : store.endedCalls()) settleCalls(store.get(id));
    }

    static String etag(Instance instance) {
        return "\"v" + instance.etag() + "\"";
    }

    private static boolean etagMatches(String header, int etag) {
        for (String t : header.split(",")) {
            String tag = t.trim();
            if (tag.equals("*") || tag.equals("\"v" + etag + "\"")) return true;
        }
        return false;
    }

    Map<String, Object> representation(Instance instance, String locale, String channel) {
        return representation(instance, locale, channel, null, null);
    }

    /**
     * As above, with the view fitted to the component versions the app has, when it gave them, and for
     * the session that reads the step, which guards see.
     */
    Map<String, Object> representation(Instance instance, String locale, String channel, Map<String, Set<Integer>> components, Session session) {
        Journey journey = definitionFor(instance);
        Journey.State state = journey.states().get(instance.state());
        String base = options.basePath() + "/journeys/" + journey.id() + "/instances/" + instance.id();
        Map<String, Object> actions = new LinkedHashMap<>();
        if (!state.fin() && state.call() == null) {
            boolean hasInputs = !state.inputs().isEmpty();
            Map<String, Journey.Transition> events = new LinkedHashMap<>(state.on());
            journey.anyEvents().forEach(events::putIfAbsent);
            events.forEach((event, tr) -> {
                if ((tr.guard() != null && hasInputs) || guardPasses(tr, instance.context(), session)) {
                    actions.put(event, Map.of("method", "POST", "href",
                            base + "/events/" + java.net.URLEncoder.encode(event, java.nio.charset.StandardCharsets.UTF_8)));
                }
            });
        }
        Map<String, Object> rep = new LinkedHashMap<>();
        rep.put("journey", journey.id());
        rep.put("version", journey.version());
        // The path of the journey as loaded now, which is where addresses find it.
        rep.put("path", journeys.getOrDefault(journey.id(), journey).path());
        rep.put("instance", instance.id());
        rep.put("state", instance.state());
        rep.put("stage", journey.stageOf().get(instance.state()));
        rep.put("title", state.title() == null ? null : copy.text(state.title(), new Copy.Opts(locale, channel, instance.context())));
        if (state.fin()) rep.put("outcome", state.outcome());
        rep.putAll(drawStep(state.view(), new Copy.Opts(locale, channel, instance.context()), components, copy));
        // A step the app cannot draw offers no actions, so nothing is sent from a step nobody saw. It
        // shows nothing either, so it leaves out every sensitive value.
        rep.put("context", Marks.withhold(instance.context(), rep.containsKey("fallback")
                ? Marks.withheldBy(journey.marks(), null, List.of())
                : journey.withheld().get(state.name())));
        rep.put("actions", rep.containsKey("fallback") ? Map.of() : actions);
        Map<String, Object> links = new LinkedHashMap<>();
        links.put("self", Map.of("href", base));
        // Names the version when it is not the current one, whose stages and states may be others.
        Journey current = journeys.get(journey.id());
        links.put("journey", Map.of("href", options.basePath() + "/journeys/" + journey.id()
                + (current != null && current.version() != journey.version() ? "?version=" + journey.version() : "")));
        links.put("history", Map.of("href", base + "/history"));
        if (instance.next() != null) links.put("next", hrefOf(instance.next()));
        if (instance.call() != null) links.put("call", hrefOf(instance.call()));
        if (instance.fin() && instance.caller() != null) links.put("return", hrefOf(instance.caller()));
        rep.put("links", links);
        return rep;
    }

    private Map<String, Object> hrefOf(Instance.Ref ref) {
        return Map.of("href", options.basePath() + "/journeys/" + ref.journey() + "/instances/" + ref.id());
    }

    /** A context sent to the engine: a JSON object with only the top-level keys the journey declares. */
    private static Map<String, Object> checkContext(Journey journey, Object value, String what) {
        Object ctx = value == null ? new LinkedHashMap<String, Object>() : value;
        if (!(ctx instanceof Map)) throw new Problem(400, "bad-request", "Bad request", "The " + what + " must be a JSON object");
        Map<String, Object> context = Json.obj(Json.deepCopy(ctx));
        List<String> undeclared = context.keySet().stream().filter(k -> !journey.contextKeys().contains(k)).toList();
        if (!undeclared.isEmpty()) {
            throw new Problem(422, "invalid-context", "Invalid " + what,
                    "Not declared in the journey's context: " + String.join(", ", undeclared));
        }
        return context;
    }

    /**
     * The initial context a client sent, checked: only what the journey's {@code startContext} lists.
     * Values from the journeys that go on to this one or call it go straight to {@code start}.
     */
    static Map<String, Object> clientContext(Journey journey, Object body) {
        Map<String, Object> context = checkContext(journey, body, "initial context");
        List<String> refused = new ArrayList<>();
        notAllowed(context, journey.startContext(), "", refused);
        if (!refused.isEmpty()) {
            throw new Problem(422, "invalid-context", "Invalid initial context", "A client may not set: " + String.join(", ", refused));
        }
        return context;
    }

    /** Adds the paths in a context that are neither in {@code allowed} nor inside a path that is. */
    private static void notAllowed(Map<String, Object> context, List<List<String>> allowed, String at, List<String> refused) {
        context.forEach((key, value) -> {
            List<List<String>> inside = allowed.stream().filter(p -> p.get(0).equals(key)).map(p -> p.subList(1, p.size())).toList();
            if (inside.stream().anyMatch(List::isEmpty)) return;
            if (!inside.isEmpty() && value instanceof Map) notAllowed(Json.obj(value), inside, at + key + ".", refused);
            else refused.add(at + key);
        });
    }

    /**
     * The journey file as loaded, for the definition endpoint: every transition, in {@code on},
     * {@code always} and {@code anyState}, in object form. See "Inspector" in engines/README.md.
     */
    static Map<String, Object> definition(Journey journey) {
        Map<String, Object> def = Json.obj(Json.deepCopy(journey.raw()));
        Map<String, Object> machine = Json.objOrEmpty(def.get("machine"));
        for (Object s : Json.objOrEmpty(machine.get("states")).values()) {
            if (!(s instanceof Map)) continue;
            Map<String, Object> state = Json.obj(s);
            if (state.get("on") instanceof Map) Json.obj(state.get("on")).replaceAll((event, t) -> asTransition(t));
            if (state.get("always") instanceof List<?> always) state.put("always", always.stream().map(Engine::asTransition).toList());
            if (Json.objOrEmpty(state.get("call")).get("on") instanceof Map<?, ?> outcomes) Json.obj(outcomes).replaceAll((outcome, t) -> asTransition(t));
        }
        if (machine.get("anyState") instanceof Map) Json.obj(machine.get("anyState")).replaceAll((event, t) -> asTransition(t));
        return def;
    }

    private static Object asTransition(Object t) {
        if (!(t instanceof String target)) return t;
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("target", target);
        return out;
    }

    /**
     * A state of a version of a journey, drawn on the given context without an instance:
     * nothing is saved, and no side effect, provider or timer runs. Guards do run, on that context.
     */
    Map<String, Object> preview(Journey journey, String stateName, Object body, String locale, String channel, Map<String, Set<Integer>> components) {
        Map<String, Object> preview = previewJourney(journey, copy, stateName, body, locale, channel, components);
        if (journey.version() != journey(journey.id()).version()) {
            String query = "?version=" + journey.version();
            Json.obj(preview.get("links")).replaceAll((rel, link) -> Map.of("href", Json.obj(link).get("href") + query));
        }
        return preview;
    }

    // A view fitted to the app's component versions, when it said which it has, with its copy resolved.
    private Map<String, Object> drawStep(Map<String, Object> view, Copy.Opts opts, Map<String, Set<Integer>> components, Copy copy) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (view == null) {
            out.put("view", null);
            return out;
        }
        Map<String, Object> fitted = components == null ? view : schemas.fit(view, components);
        List<String> lacking = components == null ? List.of() : schemas.missing(fitted, components);
        if (lacking.isEmpty()) {
            out.put("view", copy.resolveView(fitted, schemas, opts));
        } else {
            out.put("view", null);
            out.put("fallback", Map.of("reason", "update", "components", lacking));
        }
        return out;
    }

    /**
     * Settles an instance just answered with or without a fallback step. Only the fallback and timer
     * columns change: not the version, context or history.
     *
     * <p>A step that becomes a fallback is marked from now, counted, and recorded as one analytics
     * event, and its timer pauses, so updating the app does not abandon the journey. A pause lasts at
     * most fallbackPauseMaxMs: the paused deadline is that much later than the running one, so the
     * sweeper fires it then. A timer with pausesOnFallback false is left running. A step answered
     * without a fallback again ends it: its time is added up for health, and the timer resumes with
     * the time it had left. Another fallback answer while it is one changes nothing.
     */
    @SuppressWarnings("unchecked")
    void settleFallback(Instance instance, Map<String, Object> fallback, String channel, String client) throws SQLException {
        if (instance.fin()) return;
        long now = System.currentTimeMillis();
        if (fallback != null && instance.fallbackSince() == null) {
            Journey journey = definitionFor(instance);
            boolean pauses = instance.timerDue() != null && instance.timerLeft() == null && journey.timers().stream()
                    .anyMatch(t -> t.event().equals(instance.timerEvent()) && t.pausesOnFallback());
            Long left = pauses ? Math.max(0, instance.timerDue() - now) : null;
            Long due = pauses ? now + options.fallbackPauseMaxMs() + left : null;
            if (!store.startFallback(instance.id(), instance.etag(), now, due, left)) return;
            Map<String, Object> event = new LinkedHashMap<>();
            event.put("name", journey.id() + "." + instance.state() + ".fallback");
            event.put("journey", journey.id());
            event.put("journeyVersion", journey.version());
            event.put("instance", instance.id());
            event.put("event", "fallback");
            event.put("state", instance.state());
            event.put("components", (List<String>) fallback.get("components"));
            event.put("channel", channel);
            event.put("client", client);
            event.put("at", Instant.ofEpochMilli(now).toString());
            synchronized (this) {
                options.analytics().accept(event);
            }
        } else if (fallback == null && (instance.fallbackSince() != null || instance.timerLeft() != null)) {
            Long due = instance.timerLeft() != null && instance.timerDue() != null
                    ? Math.min(instance.timerDue(), now + instance.timerLeft()) : null;
            store.endFallback(instance.id(), instance.etag(), instance.fallbackSince(), now, due);
        }
    }

    /** A preview of a state of any compiled journey, such as a draft, with its copy. */
    Map<String, Object> previewJourney(Journey journey, Copy copy, String stateName, Object body, String locale, String channel,
            Map<String, Set<Integer>> components) {
        Journey.State state = journey.states().get(stateName);
        if (state == null) throw new Problem(404, "not-found", "State not found", "No state \"" + stateName + "\" in " + journey.id());
        Map<String, Object> context = checkContext(journey, body, "context");
        Map<String, Object> actions = new LinkedHashMap<>();
        if (!state.fin() && state.always() == null && state.call() == null) {
            Map<String, Journey.Transition> events = new LinkedHashMap<>(state.on());
            journey.anyEvents().forEach(events::putIfAbsent);
            events.forEach((event, tr) -> actions.put(event, previewOf(tr, context)));
        }
        String href = options.basePath() + "/journeys/" + journey.id();
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("journey", journey.id());
        p.put("version", journey.version());
        p.put("state", state.name());
        p.put("title", state.title() == null ? null : copy.text(state.title(), new Copy.Opts(locale, channel, context)));
        if (state.fin()) p.put("outcome", state.outcome());
        p.putAll(drawStep(state.view(), new Copy.Opts(locale, channel, context), components, copy));
        p.put("context", context);
        p.put("actions", actions);
        if (state.always() != null) {
            p.put("always", state.always().stream().map(tr -> previewOf(tr, context)).toList());
            String next = state.name();
            while (journey.states().get(next).always() != null) {
                next = journey.states().get(next).always().stream().filter(t -> guardHolds(t, context)).findFirst().orElseThrow().target();
            }
            p.put("next", next);
        }
        Map<String, Object> links = new LinkedHashMap<>();
        links.put("journey", Map.of("href", href));
        links.put("definition", Map.of("href", href + "/definition"));
        p.put("links", links);
        return p;
    }

    private Map<String, Object> previewOf(Journey.Transition tr, Map<String, Object> context) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("target", tr.target());
        out.put("guard", tr.guard());
        out.put("passes", guardHolds(tr, context));
        return out;
    }

    /** A guard that fails with an error does not hold. Only previews ask, on a context someone wrote. */
    private boolean guardHolds(Journey.Transition tr, Map<String, Object> context) {
        try {
            return guardPasses(tr, context, null);
        } catch (RuntimeException e) {
            return false;
        }
    }

    private synchronized void emit(Journey journey, Instance instance, Store.Entry entry) {
        Journey.State to = journey.states().get(entry.to());
        Map<String, Object> event = new LinkedHashMap<>();
        event.put("name", journey.id() + "." + (entry.from() != null ? entry.from() : entry.to()) + "." + entry.event());
        event.put("journey", journey.id());
        event.put("journeyVersion", journey.version());
        event.put("instance", instance.id());
        event.put("event", entry.event());
        event.put("from", entry.from());
        event.put("to", entry.to());
        event.put("outcome", to.fin() ? to.outcome() : null);
        event.put("channel", entry.channel());
        event.put("client", entry.client());
        event.put("at", entry.at());
        options.analytics().accept(event);
    }
}
