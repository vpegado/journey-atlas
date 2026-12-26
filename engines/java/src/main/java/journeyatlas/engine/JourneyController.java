package journeyatlas.engine;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.core.JacksonException;

/**
 * The journey API. Responses are written directly, so the media type, problems and headers are
 * exactly those of the contract rather than Spring's own content negotiation. Registered by
 * {@link JourneyAtlasAutoConfiguration}, under the engine's base path.
 */
@RestController
class JourneyController {
    private static final Logger log = LoggerFactory.getLogger(JourneyController.class);
    static final String MEDIA_TYPE = "application/vnd.journey-atlas+json; version=1";
    private static final List<String> ACCEPTED =
            List.of("application/vnd.journey-atlas+json", "application/json", "application/*", "*/*");
    private static final List<String> EVENT_STREAM = List.of("text/event-stream", "text/*", "*/*");
    private static final int MAX_BODY = 1024 * 1024;
    private static final List<Pattern> KNOWN = List.of(
            Pattern.compile("^/health$"),
            Pattern.compile("^/journeys$"),
            Pattern.compile("^/journeys/[^/]+$"),
            Pattern.compile("^/journeys/[^/]+/instances$"),
            Pattern.compile("^/journeys/[^/]+/instances/[^/]+$"),
            Pattern.compile("^/journeys/[^/]+/instances/[^/]+/history$"),
            Pattern.compile("^/journeys/[^/]+/instances/[^/]+/changes$"),
            Pattern.compile("^/journeys/[^/]+/instances/[^/]+/events/[^/]+$"));
    private static final List<Pattern> INSPECTOR = List.of(
            Pattern.compile("^/journeys/[^/]+/definition$"),
            Pattern.compile("^/journeys/[^/]+/states/[^/]+/preview$"),
            Pattern.compile("^/journeys/[^/]+/source$"),
            Pattern.compile("^/copy/source$"),
            Pattern.compile("^/authoring$"),
            Pattern.compile("^/drafts/validate$"),
            Pattern.compile("^/drafts/preview$"));

    private final Engine engine;
    private final Changes changes;
    private final String base;
    private final boolean inspector;
    private final Authoring authoring;

    JourneyController(JourneyAtlas atlas) {
        this.authoring = atlas.authoring();
        this.engine = atlas.engine();
        this.changes = atlas.changes();
        this.base = atlas.basePath();
        this.inspector = engine.options.inspector();
    }

    /** Who a request comes from; null when sessions are off. No session is 401, before anything else is told. */
    private Caller caller(HttpServletRequest req) {
        if (engine.options.identify() == null) return null;
        Caller caller = engine.options.identify().apply(req);
        if (caller == null) throw Engine.noSession();
        return caller;
    }

    /**
     * Checked before an instance is read or its body answered, since reading a step can pause its
     * timer and a 412 holds the whole step.
     */
    private Session allow(HttpServletRequest req, String id, String iid, Access.Action action) throws java.sql.SQLException {
        Caller caller = caller(req);
        return caller == null ? null : engine.authorize(caller, id, iid, action);
    }

    /** With sessions on, what one person sees must not be kept for the next. */
    private void personal(HttpServletResponse res) {
        if (engine.options.identify() != null) res.setHeader("Cache-Control", "no-store");
    }

    @GetMapping("/journeys")
    void listJourneys(HttpServletRequest req, HttpServletResponse res) throws IOException {
        checkAccept(req);
        List<Object> list = engine.journeys.values().stream()
                .sorted((a, b) -> a.id().compareTo(b.id()))
                .map(j -> {
                    Map<String, Object> entry = new LinkedHashMap<>();
                    entry.put("id", j.id());
                    entry.put("name", j.name());
                    entry.put("path", j.path());
                    entry.put("version", j.version());
                    Journey candidate = engine.candidates.get(j.id());
                    if (inspector) entry.put("candidate", candidate == null ? null : candidate.version());
                    entry.put("links", Map.of("self", Map.of("href", base + "/journeys/" + j.id())));
                    return (Object) entry;
                })
                .toList();
        sendJson(res, 200, Map.of("journeys", list));
    }

    /** The health dashboard: HTML for browsers, JSON when asked for. It does its own negotiation. */
    @GetMapping("/health")
    void health(HttpServletRequest req, HttpServletResponse res) throws Exception {
        if (engine.options.identify() != null && !engine.options.healthAccess().test(req)) {
            throw new Problem(403, "forbidden", "Forbidden", "The health dashboard is not open to this request");
        }
        String daysText = req.getParameter("days") == null ? "28" : req.getParameter("days");
        String minText = req.getParameter("min") == null ? "20" : req.getParameter("min");
        Number days = daysText.matches("\\d+") ? (Number) Long.parseLong(daysText)
                : daysText.matches("\\d*\\.\\d+") ? (Number) Double.parseDouble(daysText) : null;
        Integer min = minText.matches("\\d+") ? Integer.parseInt(minText) : null;
        if (days == null || days.doubleValue() <= 0 || min == null || min < 1) {
            throw new Problem(400, "bad-request", "Bad request", "days must be above 0, and min a whole number of at least 1");
        }
        Map<String, Object> report = Health.report(List.copyOf(engine.journeys.values()), engine.store.healthRows(),
                Health.coverageOf(engine.options.coverage().get()), System.currentTimeMillis(), days, min, engine.candidates, engine.releases());
        String accept = req.getHeader("Accept") == null ? "" : req.getHeader("Accept").toLowerCase();
        boolean json = accept.contains("application/json") && !accept.contains("text/html");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("Vary", "Accept");
        write(res, 200, json ? "application/json" : "text/html; charset=utf-8", json ? Json.write(report) : Health.html(report));
    }

    /** The version of a journey a request asks for with ?version=, or its current one. */
    private Journey askedVersion(HttpServletRequest req, String id) throws SQLException {
        String version = req.getParameter("version");
        if (version != null && !version.matches("[1-9]\\d{0,8}")) {
            throw new Problem(400, "bad-request", "Bad request", "version must be a whole number above 0");
        }
        return engine.journeyVersion(id, version == null ? null : Integer.valueOf(version));
    }

    @GetMapping("/journeys/{id}")
    void getJourney(@PathVariable("id") String idOrPath, HttpServletRequest req, HttpServletResponse res) throws Exception {
        String id = engine.journeyIdFor(idOrPath);
        checkAccept(req);
        Journey j = askedVersion(req, id);
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("id", j.id());
        body.put("name", j.name());
        body.put("path", j.path());
        body.put("version", j.version());
        body.put("tier", j.tier());
        body.put("channels", j.channels());
        body.put("locales", j.locales());
        body.put("initial", j.initial());
        body.put("states", List.copyOf(j.states().keySet()));
        // The stages as the journey file has them, which loading checked.
        List<Map<String, Object>> stages = new java.util.ArrayList<>();
        for (Object s : j.raw().get("stages") instanceof List<?> list ? list : List.of()) {
            Map<String, Object> stage = Json.obj(s);
            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("id", stage.get("id"));
            entry.put("states", stage.get("states"));
            if (stage.get("enter") instanceof Map<?, ?> enter) {
                entry.put("enter", Map.of("event", enter.get("event"), "values", enter.get("values") instanceof Map<?, ?> v ? v : Map.of()));
            }
            stages.add(entry);
        }
        body.put("stages", stages);
        body.put("links", Map.of(
                "self", Map.of("href", base + "/journeys/" + j.id()),
                "instances", Map.of("href", base + "/journeys/" + j.id() + "/instances", "method", "POST")));
        sendJson(res, 200, body);
    }

    @GetMapping("/journeys/{id}/definition")
    void getDefinition(@PathVariable("id") String idOrPath, HttpServletRequest req, HttpServletResponse res) throws Exception {
        String id = engine.journeyIdFor(idOrPath);
        if (!inspector) notFound(req, base, false);
        checkAccept(req);
        sendJson(res, 200, Engine.definition(askedVersion(req, id)));
    }

    @PostMapping("/journeys/{id}/states/{state}/preview")
    void previewState(@PathVariable("id") String idOrPath, @PathVariable String state, HttpServletRequest req, HttpServletResponse res)
            throws Exception {
        String id = engine.journeyIdFor(idOrPath);
        if (!inspector) notFound(req, base, false);
        checkAccept(req);
        Journey journey = askedVersion(req, id);
        Object body = readJson(req);
        String locale = Copy.negotiate(req.getHeader("Accept-Language"), journey.locales(), engine.options.defaultLocale());
        res.setHeader("Content-Language", locale);
        res.setHeader("Vary", VARY);
        sendJson(res, 200, engine.preview(journey, state, body, locale, channel(req), components(req)));
    }

    @GetMapping("/journeys/{id}/source")
    void getSource(@PathVariable("id") String idOrPath, HttpServletRequest req, HttpServletResponse res) throws IOException {
        String id = engine.journeyIdFor(idOrPath);
        if (!inspector) notFound(req, base, false);
        checkAccept(req);
        engine.journey(id);
        JourneyAtlas.SourceFile source = authoring.source(id);
        if (source == null) throw new Problem(404, "not-found", "Source not found", "The host gave no source file for " + id);
        sendJson(res, 200, Map.of("path", source.path(), "text", source.text()));
    }

    @GetMapping("/copy/source")
    void getCopySource(HttpServletRequest req, HttpServletResponse res) throws IOException {
        if (!inspector) notFound(req, base, false);
        checkAccept(req);
        sendJson(res, 200, Map.of("files", authoring.copySources().stream().map(f -> Map.of("path", f.path(), "text", f.text())).toList()));
    }

    @GetMapping("/authoring")
    void getAuthoring(HttpServletRequest req, HttpServletResponse res) throws IOException {
        if (!inspector) notFound(req, base, false);
        checkAccept(req);
        sendJson(res, 200, authoring.options());
    }

    @PostMapping("/drafts/validate")
    void validateDraft(HttpServletRequest req, HttpServletResponse res) throws IOException {
        if (!inspector) notFound(req, base, false);
        checkAccept(req);
        sendJson(res, 200, Map.of("errors", compileDraft(readJson(req)).errors()));
    }

    @PostMapping("/drafts/preview")
    void previewDraft(HttpServletRequest req, HttpServletResponse res) throws IOException {
        if (!inspector) notFound(req, base, false);
        checkAccept(req);
        Object body = readJson(req);
        Authoring.Draft draft = compileDraft(body);
        if (!(((Map<?, ?>) body).get("state") instanceof String state)) throw new Problem(400, "bad-request", "Bad request", "The body has no state");
        if (draft.journey() == null) {
            throw new Problem(422, "invalid-journey", "Invalid journey", "The draft does not validate", Map.of("errors", draft.errors()));
        }
        String locale = Copy.negotiate(req.getHeader("Accept-Language"), draft.journey().locales(), engine.options.defaultLocale());
        res.setHeader("Content-Language", locale);
        res.setHeader("Vary", VARY);
        sendJson(res, 200, engine.previewJourney(draft.journey(), draft.copy(), state, ((Map<?, ?>) body).get("context"), locale, channel(req), components(req)));
    }

    // A draft's body, { journey, copy?, ... }, compiled: copy holds catalog entries over the loaded ones.
    private Authoring.Draft compileDraft(Object body) {
        if (!(body instanceof Map<?, ?> map)) throw new Problem(400, "bad-request", "Bad request", "The body must be a JSON object");
        if (!map.containsKey("journey")) throw new Problem(400, "bad-request", "Bad request", "The body has no journey");
        Object copy = map.get("copy");
        if (copy != null && !(copy instanceof Map<?, ?>)) throw new Problem(400, "bad-request", "Bad request", "copy must be an object of catalog entries");
        return authoring.compile(map.get("journey"), copy);
    }

    @PostMapping("/journeys/{id}/instances")
    void startInstance(@PathVariable("id") String idOrPath, HttpServletRequest req, HttpServletResponse res) throws Exception {
        String id = engine.journeyIdFor(idOrPath);
        checkAccept(req);
        Caller caller = caller(req);
        engine.journey(id);
        Object body = readJson(req);
        // What a client may set is for the version it gets to say.
        Engine.ReleasedTo to = caller == null ? new Engine.ReleasedTo(null, null, null, null)
                : new Engine.ReleasedTo(caller.key(), caller.user(), caller.session(), null);
        Journey chosen = engine.choose(id, to);
        Map<String, Object> context = Engine.clientContext(chosen, body);
        Session session = caller == null ? null : engine.openSession(caller);
        String owner = session == null ? null : session.id();
        Instance instance = engine.start(chosen, context, new Engine.Who(channel(req), client(req), owner), null, to);
        res.setHeader("Location", base + "/journeys/" + id + "/instances/" + instance.id());
        sendInstance(req, res, 201, instance, session);
    }

    @GetMapping("/journeys/{id}/instances/{iid}")
    void getInstance(@PathVariable("id") String idOrPath, @PathVariable String iid, HttpServletRequest req, HttpServletResponse res)
            throws Exception {
        String id = engine.journeyIdFor(idOrPath);
        checkAccept(req);
        Session session = allow(req, id, iid, Access.Action.READ);
        sendInstance(req, res, 200, engine.get(id, iid), session);
    }

    @GetMapping("/journeys/{id}/instances/{iid}/history")
    void getHistory(@PathVariable("id") String idOrPath, @PathVariable String iid, HttpServletRequest req, HttpServletResponse res)
            throws Exception {
        String id = engine.journeyIdFor(idOrPath);
        checkAccept(req);
        allow(req, id, iid, Access.Action.READ);
        personal(res);
        sendJson(res, 200, Map.of("entries", engine.history(id, iid)));
    }

    /** The instance's versions as server-sent events. See "Changes" in engines/README.md. */
    @GetMapping("/journeys/{id}/instances/{iid}/changes")
    SseEmitter streamChanges(@PathVariable("id") String idOrPath, @PathVariable String iid, HttpServletRequest req, HttpServletResponse res)
            throws Exception {
        String id = engine.journeyIdFor(idOrPath);
        if (!accepts(req, EVENT_STREAM)) {
            throw new Problem(406, "not-acceptable", "Not acceptable", "This resource is served as text/event-stream");
        }
        Caller caller = caller(req);
        if (caller != null) engine.authorize(caller, id, iid, Access.Action.READ);
        SseEmitter emitter = changes.open(iid, caller == null ? null : caller.session(), () -> engine.get(id, iid).etag(), () -> {
            if (caller != null) engine.authorize(caller, id, iid, Access.Action.READ);
        });
        res.setHeader("Cache-Control", "no-store");
        return emitter;
    }

    @PostMapping("/journeys/{id}/instances/{iid}/events/{event}")
    void fireEvent(@PathVariable("id") String idOrPath, @PathVariable String iid, @PathVariable String event, HttpServletRequest req,
            HttpServletResponse res) throws Exception {
        String id = engine.journeyIdFor(idOrPath);
        checkAccept(req);
        Session session = allow(req, id, iid, Access.Action.FIRE);
        Object body = readJson(req);
        try {
            Engine.Stepped stepped = engine.fire(id, iid, event, body == null ? new LinkedHashMap<>() : body,
                    req.getHeader("If-Match"), new Engine.Who(channel(req), client(req), session == null ? null : session.id()), session);
            Session after = stepped.session();
            if (session != null && after != null && after.signedInAt() != null && !after.signedInAt().equals(session.signedInAt())) {
                engine.options.onSignIn().apply(req, after).forEach(res::setHeader);
            }
            sendInstance(req, res, 200, stepped.instance(), after);
        } catch (Problem.PreconditionFailed e) {
            sendInstance(req, res, 412, e.instance, session);
        }
    }

    /**
     * Paths of the API that no endpoint above takes, or not with this method. Two mappings, because
     * Spring ranks a mapping with more matching patterns above one with fewer, and "/journeys/**"
     * matches "/journeys" too.
     */
    @RequestMapping({"/journeys", "/health"})
    void fallback(HttpServletRequest req) {
        notFound(req, base, inspector);
    }

    @RequestMapping("/journeys/**")
    void fallbackBelow(HttpServletRequest req) {
        notFound(req, base, inspector);
    }

    /** The journey editor's paths, with another method. */
    @RequestMapping({"/copy/source", "/authoring", "/drafts/validate", "/drafts/preview"})
    void fallbackAuthoring(HttpServletRequest req) {
        notFound(req, base, inspector);
    }

    /**
     * Answers 405 for a path of the API with another method, and 404 for any other path. The
     * inspector's paths are the API's only when it is on.
     */
    static void notFound(HttpServletRequest req, String base, boolean inspector) {
        checkAccept(req);
        String uri = req.getRequestURI().substring(req.getContextPath().length());
        String path = uri.startsWith(base) ? uri.substring(base.length()) : uri;
        if (KNOWN.stream().anyMatch(p -> p.matcher(path).matches())
                || (inspector && INSPECTOR.stream().anyMatch(p -> p.matcher(path).matches()))) {
            throw new Problem(405, "method-not-allowed", "Method not allowed", req.getMethod() + " is not allowed here");
        }
        throw new Problem(404, "not-found", "Not found", "No resource at " + req.getRequestURI());
    }

    @ExceptionHandler(Problem.class)
    void onProblem(Problem p, HttpServletResponse res) throws IOException {
        sendProblem(res, p);
    }

    @ExceptionHandler(Exception.class)
    void onError(Exception e, HttpServletResponse res) throws IOException {
        log.error("request failed", e);
        sendProblem(res, new Problem(500, "internal", "Internal error", "The engine failed; see its log"));
    }

    private static void checkAccept(HttpServletRequest req) {
        if (!accepts(req, ACCEPTED)) {
            throw new Problem(406, "not-acceptable", "Not acceptable", "This server serves " + MEDIA_TYPE);
        }
    }

    private static boolean accepts(HttpServletRequest req, List<String> types) {
        String header = req.getHeader("Accept");
        if (header == null || header.isBlank()) return true;
        for (String range : header.split(",")) {
            String[] parts = range.trim().split(";");
            String type = parts[0].trim().toLowerCase();
            double q = 1;
            for (int i = 1; i < parts.length; i++) {
                String p = parts[i].trim();
                if (p.startsWith("q=")) {
                    try {
                        q = Double.parseDouble(p.substring(2));
                    } catch (NumberFormatException e) {
                        q = 0;
                    }
                }
            }
            if (types.contains(type) && q > 0) return true;
        }
        return false;
    }

    private static Object readJson(HttpServletRequest req) throws IOException {
        byte[] bytes = req.getInputStream().readNBytes(MAX_BODY + 1);
        if (bytes.length > MAX_BODY) throw new Problem(413, "bad-request", "Body too large", "The body is over 1 MiB");
        String text = new String(bytes, StandardCharsets.UTF_8).strip();
        if (text.isEmpty()) return null;
        try {
            return Json.parse(text);
        } catch (JacksonException e) {
            throw new Problem(400, "bad-request", "Bad request", "The body is not valid JSON");
        }
    }

    /** A step's body differs by language, and by the component versions the app said it has. */
    private static final String VARY = "Accept-Language, Journey-Components";

    /** The component versions the app says it has, from Journey-Components, or null. */
    private static Map<String, Set<Integer>> components(HttpServletRequest req) {
        var headers = req.getHeaders("Journey-Components");
        return Schemas.parseAppComponents(headers == null ? null : String.join(",", java.util.Collections.list(headers)));
    }

    /** The app and its version, from Journey-Client, or null. */
    private static String client(HttpServletRequest req) {
        String c = req.getHeader("Journey-Client");
        return c == null || c.isBlank() ? null : c.trim();
    }

    private static String channel(HttpServletRequest req) {
        String c = req.getHeader("Journey-Channel");
        return c == null || c.isEmpty() ? "unknown" : c;
    }

    private void sendInstance(HttpServletRequest req, HttpServletResponse res, int status, Instance instance, Session session) throws IOException {
        Journey journey = engine.definitionFor(instance);
        String locale = Copy.negotiate(req.getHeader("Accept-Language"), journey.locales(), engine.options.defaultLocale());
        res.setHeader("ETag", Engine.etag(instance));
        res.setHeader("Content-Language", locale);
        res.setHeader("Vary", VARY);
        personal(res);
        Map<String, Object> representation = engine.representation(instance, locale, channel(req), components(req), session);
        // A fallback step is recorded once, and pauses the instance's timer.
        try {
            @SuppressWarnings("unchecked")
            Map<String, Object> fallback = (Map<String, Object>) representation.get("fallback");
            engine.settleFallback(instance, fallback, channel(req), client(req));
        } catch (java.sql.SQLException e) {
            throw new IllegalStateException(e);
        }
        sendJson(res, status, representation);
    }

    private static void sendJson(HttpServletResponse res, int status, Object body) throws IOException {
        write(res, status, MEDIA_TYPE, Json.write(body));
    }

    static void sendProblem(HttpServletResponse res, Problem p) throws IOException {
        // A 401 must name a scheme; how a session is proven is the host's own.
        if (p.status == 401) res.setHeader("WWW-Authenticate", "Journey-Session");
        write(res, p.status, "application/problem+json", Json.write(p.toMap()));
    }

    private static void write(HttpServletResponse res, int status, String contentType, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        res.setStatus(status);
        res.setHeader("Content-Type", contentType);
        res.setContentLength(bytes.length);
        res.getOutputStream().write(bytes);
    }
}
