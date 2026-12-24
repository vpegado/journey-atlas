package journeyatlas.engine;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.context.annotation.Bean;

/** The engine as a host uses it: its own design system, handlers and providers, given as values. */
class LibraryTest {
    /** Handlers whose behaviour the tests change. */
    static final class Handlers {
        final AtomicInteger profile = new AtomicInteger();
        final AtomicInteger queue = new AtomicInteger();
        final AtomicInteger receipt = new AtomicInteger();
        final AtomicBoolean profileFails = new AtomicBoolean();
        final AtomicBoolean receiptFails = new AtomicBoolean(true);

        JourneyAtlas.Builder builder() {
            return JourneyAtlas.builder()
                    .journeys(List.of(Fixture.order(), Fixture.queue()))
                    .components(Fixture.components())
                    .copy(Fixture.copy())
                    .service("orders.place", ctx -> Map.of("order", Map.of("placed", true)))
                    .provider("profile.lookup", ctx -> {
                        int n = profile.incrementAndGet();
                        if (profileFails.get()) throw new ServiceException("profiles are down");
                        return Map.of("profile", Map.of("displayName", ctx.get("name") + " (" + n + ")"));
                    })
                    .provider("queue.position", ctx -> Map.of("queue", Map.of("position", queue.incrementAndGet())))
                    .provider("receipt.fetch", ctx -> {
                        receipt.incrementAndGet();
                        if (receiptFails.get()) throw new IllegalStateException("no receipt yet");
                        return Map.of("receipt", Map.of("id", "r-1"));
                    });
        }
    }

    private static String errorsFor(java.util.function.Consumer<Map<String, Object>> edit, java.util.function.Consumer<JourneyAtlas.Builder> more) {
        Map<String, Object> journey = Fixture.order();
        edit.accept(Json.obj(Json.obj(journey.get("machine")).get("states")));
        JourneyAtlas.Builder b = JourneyAtlas.builder()
                .journeys(List.of(new JourneyAtlas.Source("order.json", journey)))
                .components(Fixture.components())
                .copy(Fixture.copy())
                .service("orders.place", ctx -> null);
        more.accept(b);
        return String.join("\n", b.validate());
    }

    private static Map<String, Object> state(Map<String, Object> states, String name) {
        return Json.obj(states.get(name));
    }

    @Test
    void validation() {
        assertEquals(List.of(), new Handlers().builder().validate());
        java.util.function.Consumer<JourneyAtlas.Builder> withProvider = b -> b.provider("profile.lookup", ctx -> null);

        assertEquals("order.json: T-1: machine.states.review.load: provider \"profile.lookup\" has no implementation in this engine",
                errorsFor(s -> {}, b -> {}));
        assertTrue(errorsFor(s -> state(s, "edit").put("onLoadError", "offline"), withProvider)
                .contains("edit.onLoadError: only a state with \"load\""));
        assertTrue(errorsFor(s -> state(s, "review").put("onLoadError", "nowhere"), withProvider)
                .contains("review.onLoadError: \"nowhere\" is not a state"));
        assertTrue(errorsFor(s -> state(s, "offline").put("load", List.of("profile.lookup")), withProvider)
                .contains("review.onLoadError: \"offline\" has a load of its own"));
        assertTrue(errorsFor(s -> state(s, "review").put("load", List.of()), withProvider)
                .contains("review.load: must be a provider name or a list"));
        // Views are checked against the host's components, not this repository's.
        assertTrue(errorsFor(s -> Json.obj(state(s, "done").get("view")).put("component", "Confirmation@1"), withProvider)
                .contains("unknown component \"Confirmation\""));

        List<Object> bad = new ArrayList<>(Fixture.components());
        bad.add(Map.of("component", "Page", "version", "1.1.0"));
        bad.add(Map.of("version", "1.0.0"));
        assertEquals(List.of("component schema \"Page\": version 1 is defined twice", "component schema #4: needs a \"component\" name"),
                JourneyAtlas.builder().components(bad).validate());
        // Another major version of a component is kept beside it.
        List<Object> kept = new ArrayList<>(Fixture.components());
        kept.add(Map.of("component", "Page", "version", "2.0.0"));
        assertEquals(List.of(), JourneyAtlas.builder().components(kept).validate());

        // A downgrade is checked when the schemas load: one major down, real props, and nothing the
        // person needs dropped.
        java.util.function.Function<Map<String, Object>, String> errors = downgrade -> {
            List<Object> withPage2 = new ArrayList<>(Fixture.components());
            withPage2.add(Map.of("component", "Page", "version", "2.0.0", "downgrade", downgrade, "props", Map.of(
                    "heading", Map.of("type", "text", "required", true),
                    "size", Map.of("type", "string", "enum", List.of("s", "l")),
                    "go", Map.of("type", "action"))));
            return String.join("\n", JourneyAtlas.builder().components(withPage2).validate());
        };
        assertEquals("", errors.apply(Map.of("to", 1, "rename", Map.of("heading", "title"), "drop", List.of("size"), "values", Map.of("size", Map.of("l", "s")))));
        assertEquals("", errors.apply(Map.of("none", "the layout cannot be shown in version 1")));
        assertEquals("component schema \"Page\": \"downgrade.to\" must be 1, the major version before", errors.apply(Map.of("to", 0)));
        assertTrue(errors.apply(Map.of("to", 1, "drop", List.of("go"))).contains("cannot drop \"go\": an action, a bind or required text"));
        assertTrue(errors.apply(Map.of("to", 1, "drop", List.of("heading"))).contains("cannot drop \"heading\""));
        assertTrue(errors.apply(Map.of("to", 1, "rename", Map.of("title", "heading"))).contains("\"downgrade.rename\" names \"title\", which is not a prop"));
        assertTrue(errors.apply(Map.of("to", 1, "values", Map.of("size", Map.of("m", "s")))).contains("\"downgrade.values.size\" maps \"m\", which size does not take"));
        assertTrue(errors.apply(Map.of("none", "")).contains("\"downgrade.none\" must say why"));
    }

    @Test
    void anEngineWhoseJourneysDoNotValidateDoesNotStart() {
        var e = assertThrows(JourneyValidationException.class,
                () -> JourneyAtlas.builder().journeys(List.of(Fixture.order())).components(Fixture.components()).copy(Fixture.copy())
                        .databaseUrl("postgres://unused").open().build());
        assertTrue(e.errors().stream().anyMatch(m -> m.contains("\"orders.place\" has no implementation")));
    }

    @Test
    void aStateLoadsItsProvidersEachTimeAnInstanceComesToRestInIt() throws Exception {
        Handlers h = new Handlers();
        List<Map<String, Object>> events = new ArrayList<>();
        try (var db = Fixture.throwawayDatabase();
                JourneyAtlas atlas = h.builder().databaseUrl(db.url()).open().sweepTimers(false).analytics(events::add).build()) {
            Engine engine = atlas.engine();
            Instance started = engine.start("T-1", null, "web");
            Instance reviewed = engine.fire("T-1", started.id(), "save", Map.of("name", "Kim"), null, "test");
            assertEquals("review", reviewed.state());
            assertEquals(Map.of("displayName", "Kim (1)"), reviewed.context().get("profile"));
            Map<String, Object> view = Json.obj(engine.representation(reviewed, "en", "web").get("view"));
            assertEquals("Hello, Kim (1)", Json.obj(view.get("props")).get("title"));
            assertEquals("done", engine.fire("T-1", started.id(), "send", Map.of(), null, "test").state());

            // A failing provider sends the instance to onLoadError, keeping nothing it would have loaded.
            Instance other = engine.start("T-1", null, "web");
            h.profileFails.set(true);
            Instance offline = engine.fire("T-1", other.id(), "save", Map.of("name", "Ana"), null, "test");
            assertEquals("offline", offline.state());
            assertFalse(offline.context().containsKey("profile"));
            assertEquals("offline", events.getLast().get("to"));
            assertEquals(List.of("edit", "offline"), engine.history("T-1", other.id()).stream().map(e -> e.get("to")).toList());

            // Coming back to the state loads again.
            h.profileFails.set(false);
            Instance retried = engine.fire("T-1", other.id(), "retry", Map.of(), null, "test");
            assertEquals("review", retried.state());
            assertEquals(Map.of("displayName", "Ana (" + h.profile.get() + ")"), retried.context().get("profile"));
        }
    }

    @Test
    void aProviderWithoutOnLoadErrorFailsTheTransitionAndSavesNothing() throws Exception {
        Handlers h = new Handlers();
        try (var db = Fixture.throwawayDatabase();
                JourneyAtlas atlas = h.builder().databaseUrl(db.url()).open().timerPoll(Duration.ofMillis(100)).build()) {
            Engine engine = atlas.engine();
            Instance started = engine.start("T-2", null, "web");
            assertEquals(Map.of("queue", Map.of("position", 1)), started.context());

            Problem p = assertThrows(Problem.class, () -> engine.fire("T-2", started.id(), "cancel", Map.of(), null, "test"));
            assertEquals(502, p.status);
            assertEquals("invoke-failed", p.slug);
            assertTrue(p.detail.startsWith("receipt.fetch: no receipt yet"), p.detail);
            assertEquals(1, engine.get("T-2", started.id()).etag());

            // A timer whose provider fails stays due, and fires at a later sweep.
            Thread.sleep(1_500);
            assertEquals("waiting", engine.get("T-2", started.id()).state());
            h.receiptFails.set(false);
            Thread.sleep(400);
            Instance over = engine.get("T-2", started.id());
            assertEquals("over", over.state());
            assertEquals(Map.of("id", "r-1"), over.context().get("receipt"));
        }
    }

    @Test
    void aCallerThatCouldNotGoOnWhenTheJourneyItCalledEndedDoesAtALaterSweep() throws Exception {
        Handlers h = new Handlers();
        Object caller = Json.parse("""
                {"id": "T-4", "name": "Caller", "version": 1, "locales": ["en"], "context": {"who": {}, "receipt": {}},
                 "machine": {"initial": "ready", "states": {
                   "ready": {"on": {"order": "ordering", "cancel": "over"}},
                   "ordering": {"call": {"journey": "T-1", "on": {"success": {"target": "ordered", "context": {"who": "name"}}}, "onError": "over"}},
                   "ordered": {"type": "final", "outcome": "success", "load": "receipt.fetch"},
                   "over": {"type": "final", "outcome": "abandoned"}}}}""");
        try (var db = Fixture.throwawayDatabase();
                JourneyAtlas atlas = h.builder().journeys(List.of(caller)).databaseUrl(db.url()).open().sweepTimers(false).build()) {
            Engine engine = atlas.engine();
            Instance started = engine.start("T-4", null, "web");
            Instance waiting = engine.fire("T-4", started.id(), "order", Map.of(), null, "test");
            assertEquals("ordering", waiting.state());
            String called = waiting.call().id();
            engine.fire("T-1", called, "save", Map.of("name", "Kim"), null, "test");
            // The receipt fails, so the called journey ends but its caller still waits.
            assertEquals("done", engine.fire("T-1", called, "send", Map.of(), null, "ios", "app/1").state());
            engine.sweep();
            assertEquals(2, engine.get("T-4", started.id()).etag());

            h.receiptFails.set(false);
            engine.sweep();
            Instance ordered = engine.get("T-4", started.id());
            assertEquals("ordered", ordered.state());
            assertEquals(3, ordered.etag());
            assertEquals(Map.of("who", "Kim", "receipt", Map.of("id", "r-1")), ordered.context());
            // It is recorded as returned by whoever ended the called journey, not by the sweeper.
            Map<String, Object> last = engine.history("T-4", started.id()).getLast();
            assertEquals(List.of("return:success", "ios", "app/1"), List.of(last.get("event"), last.get("channel"), last.get("client")));
        }
    }

    /** A Spring application with only the engine, as a host's would have it. */
    @SpringBootConfiguration
    @EnableAutoConfiguration
    static class Host {
        static String databaseUrl;

        @Bean
        JourneyAtlas journeyAtlas() throws Exception {
            return new Handlers().builder().databaseUrl(databaseUrl).open().basePath("/atlas/").sweepTimers(false).build();
        }
    }

    @Test
    void theApiIsServedUnderTheBasePathAndOtherPathsAreLeftToTheHost() throws Exception {
        try (var db = Fixture.throwawayDatabase()) {
            Host.databaseUrl = db.url();
            try (ConfigurableApplicationContext app = new SpringApplicationBuilder(Host.class)
                    .properties(Map.of("server.port", "0", "spring.main.banner-mode", "off", "logging.level.root", "WARN"))
                    .run()) {
                String base = "http://localhost:" + app.getEnvironment().getProperty("local.server.port");
                HttpClient http = HttpClient.newHttpClient();
                var get = (java.util.function.Function<String, HttpResponse<String>>) path -> send(http, HttpRequest.newBuilder(URI.create(base + path)).build());

                HttpResponse<String> elsewhere = get.apply("/elsewhere");
                assertEquals(404, elsewhere.statusCode());
                assertNotEquals("application/problem+json", elsewhere.headers().firstValue("Content-Type").orElse(""));

                Map<String, Object> list = Json.obj(Json.parse(get.apply("/atlas/journeys").body()));
                assertEquals(List.of("/atlas/journeys/T-1", "/atlas/journeys/T-2"), Json.list(list.get("journeys")).stream()
                        .map(j -> Json.getPath(j, "links.self.href")).toList());

                HttpResponse<String> created = send(http, HttpRequest.newBuilder(URI.create(base + "/atlas/journeys/T-1/instances"))
                        .POST(HttpRequest.BodyPublishers.noBody()).build());
                assertEquals(201, created.statusCode());
                Map<String, Object> body = Json.obj(Json.parse(created.body()));
                String self = (String) Json.getPath(body, "links.self.href");
                assertEquals(self, created.headers().firstValue("Location").orElse(null));
                assertTrue(self.matches("^/atlas/journeys/T-1/instances/[0-9a-f]+$"), self);
                assertEquals(self + "/events/save", Json.getPath(body, "actions.save.href"));

                HttpResponse<String> wrongMethod = send(http, HttpRequest.newBuilder(URI.create(base + "/atlas/journeys"))
                        .DELETE().build());
                assertEquals(405, wrongMethod.statusCode());
                assertEquals(404, get.apply("/atlas/nowhere").statusCode());
            }
        }
    }

    private static HttpResponse<String> send(HttpClient http, HttpRequest request) {
        try {
            return http.send(request, HttpResponse.BodyHandlers.ofString());
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
