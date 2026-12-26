package journeyatlas.engine;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Retention as it is stored. The conformance suite covers what clients see of it. */
class RetentionTest {
    private static final String LONG_AGO = "2026-01-01T00:00:00.000Z";

    private interface Work {
        void run(Engine engine, Connection db) throws Exception;
    }

    private static void with(String abandoned, Work work) throws Exception {
        Map<String, Object> order = Fixture.order();
        order.put("data", Map.of("name", "personal"));
        order.put("retention", Map.of("finished", Map.of("after", "P30D", "do", "delete"), "abandoned", Map.of("after", "P7D", "do", abandoned)));
        try (var db = Fixture.throwawayDatabase();
                var atlas = JourneyAtlas.builder().journeys(List.of(order)).components(Fixture.components()).copy(Fixture.copy())
                        .service("orders.place", ctx -> Map.of()).provider("profile.lookup", ctx -> Map.of())
                        .databaseUrl(db.url()).open().sweepTimers(false).build();
                Connection c = Store.connect(db.url())) {
            work.run(atlas.engine(), c);
        }
    }

    private static void run(Connection db, String sql) throws Exception {
        try (Statement st = db.createStatement()) {
            st.execute(sql);
        }
    }

    private static List<String> rows(Connection db, String sql) throws Exception {
        List<String> out = new ArrayList<>();
        try (Statement st = db.createStatement(); ResultSet rs = st.executeQuery(sql)) {
            while (rs.next()) {
                List<String> row = new ArrayList<>();
                for (int i = 1; i <= rs.getMetaData().getColumnCount(); i++) row.add(rs.getString(i));
                out.add(String.join("|", row.stream().map(String::valueOf).toList()));
            }
        }
        return out;
    }

    @Test
    void anAbandonedInstanceKeepsItsHistoryButNotItsMarkedValuesOrWhoseItWas() throws Exception {
        with("redact", (engine, db) -> {
            Instance i = engine.start("T-1", Map.of("name", "Kim", "order", Map.of("size", "L")), new Engine.Who("test", null, "s1"), null, "s1");
            assertFalse(engine.retain(null));
            assertEquals("edit", engine.get("T-1", i.id()).state());

            run(db, "UPDATE instances SET updated_at = '" + LONG_AGO + "'");
            engine.retain(null);
            engine.retain(null);
            assertEquals(404, assertThrows(Problem.class, () -> engine.get("T-1", i.id())).status);
            assertEquals(List.of("{\"order\":{\"size\":\"L\"}}|edit|2|f|null|" + LONG_AGO),
                    rows(db, "SELECT context, state, etag, final, session_id, updated_at FROM instances"));
            assertEquals(List.of("1|start|edit|null", "2|redacted|edit|system"), rows(db, "SELECT seq, event, to_state, actor FROM history ORDER BY seq"));
            assertEquals(1, engine.store.healthRows().size());
        });
    }

    @Test
    void aDeletedInstanceGoesWithItsHistoryAndHealthStillCountsIt() throws Exception {
        with("delete", (engine, db) -> {
            Instance i = engine.start("T-1", Map.of("name", "Kim"), "test");
            run(db, "UPDATE instances SET updated_at = '" + LONG_AGO + "'");
            List<Health.Row> before = engine.store.healthRows();
            engine.retain(null);
            assertEquals(List.of(), rows(db, "SELECT id FROM instances UNION ALL SELECT instance FROM history"));
            assertEquals(before, engine.store.healthRows());
            assertEquals(404, assertThrows(Problem.class, () -> engine.fire("T-1", i.id(), "save", Map.of(), null, "test")).status);
        });
    }

    @Test
    void aSessionIsRemovedOnceNoInstanceBelongsToItAndItHasBeenStillForLongEnough() throws Exception {
        with("delete", (engine, db) -> {
            for (String id : List.of("used", "unused", "ended")) engine.openSession(new Caller(id, "kim"));
            engine.start("T-1", Map.of(), new Engine.Who("test", null, "used"), null, "used");
            run(db, "UPDATE sessions SET created_at = '" + LONG_AGO + "'");
            engine.store.changeSession(new Store.SessionChange(new Session("ended", null, null, null), false, true));
            engine.store.changeSession(new Store.SessionChange(new Session("recent", "robin", java.time.Instant.now(), null), true, false));
            run(db, "UPDATE sessions SET created_at = '" + LONG_AGO + "' WHERE id = 'recent'");
            engine.retain(null);
            assertEquals(4, rows(db, "SELECT id FROM sessions").size());
            engine.retain(60_000L);
            assertEquals(List.of("ended", "recent", "used"), rows(db, "SELECT id FROM sessions ORDER BY id"));
        });
    }
}
