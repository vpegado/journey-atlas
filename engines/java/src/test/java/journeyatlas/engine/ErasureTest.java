package journeyatlas.engine;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;

/** Erasure as it is stored, as in Node's erasure.test.ts. The conformance suite covers what clients see of it. */
class ErasureTest {
    private interface Work {
        void run(JourneyAtlas atlas, Connection db) throws Exception;
    }

    private static void with(List<Map<String, Object>> journeys, Service place, Work work) throws Exception {
        try (var db = Fixture.throwawayDatabase();
                var atlas = JourneyAtlas.builder().journeys(journeys).components(Fixture.components()).copy(Fixture.copy())
                        .service("orders.place", place).provider("profile.lookup", ctx -> Map.of())
                        .databaseUrl(db.url()).open().sweepTimers(false).build();
                Connection c = Store.connect(db.url())) {
            work.run(atlas, c);
        }
    }

    private static List<String> rows(Connection db, String sql) throws Exception {
        List<String> out = new ArrayList<>();
        try (Statement st = db.createStatement(); ResultSet rs = st.executeQuery(sql)) {
            while (rs.next()) {
                List<String> row = new ArrayList<>();
                for (int i = 1; i <= rs.getMetaData().getColumnCount(); i++) row.add(String.valueOf(rs.getString(i)));
                out.add(String.join("|", row));
            }
        }
        return out;
    }

    @Test
    void aPersonsInstancesGoFromAllTheirSessionsWhichEndAndForgetThem() throws Exception {
        with(List.of(Fixture.order()), ctx -> Map.of(), (atlas, db) -> {
            for (Caller who : List.of(new Caller("s1", "kim"), new Caller("s2", "kim"), new Caller("s3", "robin"))) {
                atlas.start("T-1", Map.of("name", "x"), "test", who);
            }
            List<String> other = rows(db, "SELECT id FROM instances WHERE session_id = 's3'");
            assertEquals(new Erasure(2, List.of()), atlas.eraseUser("kim"));
            assertEquals(other, rows(db, "SELECT id FROM instances UNION SELECT instance FROM history"));
            assertEquals(List.of("s1|null|t|null", "s2|null|t|null", "s3|robin|f|null"),
                    rows(db, "SELECT id, user_id, ended_at IS NOT NULL, erase_requested_at FROM sessions ORDER BY id"));
            assertEquals(List.of("1|f|erased|test", "1|f|erased|test"), rows(db, "SELECT version, final, outcome, channel FROM past_instances"));
            assertThrows(IllegalArgumentException.class, () -> atlas.eraseUser(""));
        });
    }

    @Test
    void aFinishedInstanceThatMustBeKeptIsErasedOnceTheTimeHasPassed() throws Exception {
        Map<String, Object> order = Fixture.order();
        Map<String, Object> rule = Map.of("after", "P90D", "do", "delete");
        order.put("retention", Map.of("abandoned", rule, "finished",
                Map.of("after", "P90D", "do", "delete", "keepAtLeast", Map.of("for", "P60D", "reason", "Accounting law"))));
        with(List.of(order), ctx -> Map.of(), (atlas, db) -> {
            String id = atlas.start("T-1", Map.of("name", "Kim"), "test", new Caller("s1", "kim")).id();
            // One still running is not finished, so it goes at once.
            atlas.start("T-1", Map.of(), "test", new Caller("s1", "kim"));
            for (String event : List.of("save", "send")) atlas.engine().fire("T-1", id, event, Map.of(), null, "test");
            Erasure asked = atlas.eraseUser("kim");
            assertEquals(1, asked.erased());
            Erasure.Postponed kept = asked.postponed().getFirst();
            assertEquals(List.of("T-1", id, "Accounting law"), List.of(kept.journey(), kept.instance(), kept.reason()));
            assertTrue(java.time.Duration.between(java.time.Instant.now(), java.time.Instant.parse(kept.until())).toDays() >= 59);
            atlas.engine().retain(null);
            assertEquals("done", atlas.engine().get("T-1", id).state());
            assertEquals(List.of("kim|null"), rows(db, "SELECT user_id, ended_at FROM sessions"));

            try (Statement st = db.createStatement()) {
                st.execute("UPDATE instances SET updated_at = '2026-01-01T00:00:00.000Z'");
            }
            atlas.engine().retain(null);
            assertEquals(List.of(), rows(db, "SELECT id FROM instances"));
            assertEquals(List.of("null|t"), rows(db, "SELECT user_id, ended_at IS NOT NULL FROM sessions"));
        });
    }

    @Test
    @SuppressWarnings("unchecked")
    void whatAStepBeingSavedStartsIsErasedToo() throws Exception {
        Map<String, Object> next = Fixture.order();
        next.put("id", "T-5");
        var states = (Map<String, Map<String, Object>>) ((Map<String, Object>) next.get("machine")).get("states");
        states.get("done").put("then", Map.of("journey", "T-1", "context", Map.of("name", "name")));
        CountDownLatch running = new CountDownLatch(1);
        CountDownLatch go = new CountDownLatch(1);
        Service slow = ctx -> {
            running.countDown();
            go.await(5, TimeUnit.SECONDS);
            return Map.of();
        };
        with(List.of(Fixture.order(), next), slow, (atlas, db) -> {
            String id = atlas.start("T-5", Map.of("name", "Kim"), "test", null).id();
            atlas.engine().fire("T-5", id, "save", Map.of(), null, "test");
            var step = CompletableFuture.supplyAsync(() -> assertThrows(Problem.class, () -> atlas.engine().fire("T-5", id, "send", Map.of(), null, "test")));
            assertTrue(running.await(5, TimeUnit.SECONDS));
            assertEquals(1, atlas.eraseInstance(id).erased());
            go.countDown();
            assertEquals(404, step.get(5, TimeUnit.SECONDS).status);
            assertEquals(List.of(), rows(db, "SELECT id FROM instances UNION SELECT instance FROM history"));
        });
    }
}
