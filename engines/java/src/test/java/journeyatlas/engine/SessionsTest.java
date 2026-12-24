package journeyatlas.engine;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.UnaryOperator;
import org.junit.jupiter.api.Test;
import org.springframework.boot.SpringBootConfiguration;
import org.springframework.boot.autoconfigure.EnableAutoConfiguration;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.context.annotation.Bean;

/** Sessions as a host sets them up. The conformance suite covers the access rule over HTTP. */
class SessionsTest {
    @SpringBootConfiguration
    @EnableAutoConfiguration
    static class Host {
        static JourneyAtlas.Builder builder;

        @Bean
        JourneyAtlas journeyAtlas() throws Exception {
            return builder.build();
        }
    }

    private interface Work {
        void run(String base, JourneyAtlas atlas, String databaseUrl) throws Exception;
    }

    private final HttpClient http = HttpClient.newHttpClient();

    private static JourneyAtlas.Builder builder() {
        return new LibraryTest.Handlers().builder().sweepTimers(false);
    }

    private static void serve(UnaryOperator<JourneyAtlas.Builder> extra, Work work) throws Exception {
        try (var db = Fixture.throwawayDatabase()) {
            // These tests trust plain headers, which a real host must not.
            Host.builder = extra.apply(builder().databaseUrl(db.url()).identify(req ->
                    req.getHeader("X-Session") == null ? null : new Caller(req.getHeader("X-Session"), req.getHeader("X-User"))));
            try (var app = new SpringApplicationBuilder(Host.class)
                    .properties(Map.of("server.port", "0", "spring.main.banner-mode", "off", "logging.level.root", "WARN"))
                    .run()) {
                work.run("http://localhost:" + app.getEnvironment().getProperty("local.server.port"), app.getBean(JourneyAtlas.class), db.url());
            }
        }
    }

    private static HttpRequest request(String method, String url, String session, String user) {
        var b = HttpRequest.newBuilder(URI.create(url)).method(method, HttpRequest.BodyPublishers.noBody()).header("X-Session", session);
        return (user == null ? b : b.header("X-User", user)).build();
    }

    private int status(String method, String url, String session, String user) throws Exception {
        return http.send(request(method, url, session, user), HttpResponse.BodyHandlers.ofString()).statusCode();
    }

    private Object startInstance(String base, String session, String user) throws Exception {
        return Json.parse(http.send(request("POST", base + "/journeys/T-1/instances", session, user), HttpResponse.BodyHandlers.ofString()).body());
    }

    @Test
    void anEndedSessionIsRefusedAndLosesItsOpenStreamsAndItsUserKeepsTheInstance() throws Exception {
        serve(b -> b, (base, atlas, databaseUrl) -> {
            String url = base + Json.getPath(startInstance(base, "s1", "kim"), "links.self.href");
            CompletableFuture<HttpResponse<String>> stream =
                    http.sendAsync(request("GET", url + "/changes", "s1", "kim"), HttpResponse.BodyHandlers.ofString());
            Thread.sleep(300);
            try (var c = Store.connect(databaseUrl); var st = c.createStatement()) {
                assertEquals(1, st.executeUpdate("UPDATE sessions SET ended_at = 'now' WHERE id = 's1'"));
            }
            assertEquals(401, status("GET", url, "s1", "kim"));
            assertEquals(401, status("POST", base + "/journeys/T-1/instances", "s1", null));
            assertEquals(200, status("GET", url, "s2", "kim"));
            // The stream ends by itself at the next keep-alive, within 15 s.
            assertEquals(200, stream.get(17, TimeUnit.SECONDS).statusCode());
        });
    }

    @Test
    void aHostCanReplaceTheAccessRuleAndOpenTheHealthDashboard() throws Exception {
        List<Access> seen = new ArrayList<>();
        serve(b -> b.access(a -> {
            seen.add(a);
            return a.action() == Access.Action.READ;
        }).healthAccess(req -> "staff".equals(req.getHeader("X-User"))), (base, atlas, databaseUrl) -> {
            Object started = startInstance(base, "s1", "kim");
            String url = base + Json.getPath(started, "links.self.href");
            assertEquals(200, status("GET", url, "s2", "staff"));
            assertEquals(404, status("POST", url + "/events/save", "s2", "staff"));
            assertEquals(new Access(Access.Action.FIRE, new Caller("s2", "staff"),
                    new Access.Target("T-1", (String) Json.getPath(started, "instance"), "s1", "kim")), seen.get(1));
            assertEquals(200, status("GET", base + "/health", "s2", "staff"));
            assertEquals(403, status("GET", base + "/health", "s1", null));
        });
    }

    @Test
    void anInstanceTheHostStartsForAUserIsTheirsAndOneFromBeforeSessionsIsNoOnes() throws Exception {
        serve(b -> b, (base, atlas, databaseUrl) -> {
            var theirs = atlas.start("T-1", Map.of(), "web", new Caller("from-the-host", "kim"));
            assertEquals(200, status("GET", base + theirs.href(), "s1", "kim"));
            var nobodys = atlas.start("T-1", Map.of(), "web", null);
            assertEquals(404, status("GET", base + nobodys.href(), "s1", "kim"));
        });
    }

    @Test
    void aHostSignsASessionInAndOutItselfAndSigningOutEndsItsStreamsAtOnce() throws Exception {
        serve(b -> b, (base, atlas, databaseUrl) -> {
            String url = base + Json.getPath(startInstance(base, "s1", null), "links.self.href");
            atlas.signIn("s1", "kim", "bankid");
            Session session = atlas.engine().openSession(new Caller("s1", null));
            assertEquals(List.of("kim", "bankid"), List.of(session.user(), session.level()));
            assertTrue(Duration.between(session.signedInAt(), Instant.now()).abs().toSeconds() < 5);
            assertThrows(IllegalStateException.class, () -> atlas.signIn("s1", "robin", null));
            assertThrows(IllegalArgumentException.class, () -> atlas.signIn("s1", "", null));
            // Another session of the same user keeps its stream.
            var mine = http.sendAsync(request("GET", url + "/changes", "s1", null), HttpResponse.BodyHandlers.ofString());
            var others = http.sendAsync(request("GET", url + "/changes", "s2", "kim"), HttpResponse.BodyHandlers.ofString());
            Thread.sleep(500);
            atlas.signOut("s1");
            assertEquals(200, mine.get(5, TimeUnit.SECONDS).statusCode());
            Thread.sleep(200);
            assertFalse(others.isDone());
            others.cancel(true);
            assertEquals(401, status("GET", url, "s1", null));
            assertThrows(IllegalStateException.class, () -> atlas.signIn("s1", "kim", null));
            // A session that has started nothing can be ended too.
            atlas.signOut("s3");
            assertEquals(401, status("GET", url, "s3", "kim"));
        });
    }

    @Test
    void aHostMustChooseWhoMayReachAnInstance() {
        var neither = assertThrows(IllegalStateException.class, () -> builder().databaseUrl("postgres://unused").build());
        assertTrue(neither.getMessage().contains("choose who may reach an instance"));
        var both = assertThrows(IllegalStateException.class, () -> builder().databaseUrl("postgres://unused").open().identify(r -> null).build());
        assertTrue(both.getMessage().contains("not both"));
    }

    @Test
    void accessRulesNeedIdentify() {
        assertThrows(IllegalStateException.class, () -> builder().databaseUrl("postgres://unused").open().access(a -> true).build());
        assertThrows(IllegalStateException.class, () -> builder().databaseUrl("postgres://unused").open().healthAccess(r -> true).build());
    }
}
