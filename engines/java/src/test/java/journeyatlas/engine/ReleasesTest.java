package journeyatlas.engine;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Gradual release as it is stored, as in Node's releases.test.ts. The conformance suite covers what clients see of it. */
class ReleasesTest {
    private static Map<String, Object> order(int version, Map<String, Object> retention) {
        Map<String, Object> journey = new LinkedHashMap<>(Fixture.order());
        journey.put("version", version);
        journey.put("retention", retention);
        return journey;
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

    private static void run(Connection db, String sql) throws Exception {
        try (Statement st = db.createStatement()) {
            st.execute(sql);
        }
    }

    @Test
    void everyEngineGivesAKeyTheSamePlace() {
        // The same places are in the tests of the Node and Elixir engines.
        Map.of("kim", 5147, "\u00e5sa", 935, "device-7", 5055).forEach((key, place) -> {
            assertFalse(Releases.takesCandidate("T-1", 2, key, place), key);
            assertTrue(Releases.takesCandidate("T-1", 2, key, place + 1), key);
        });
        assertEquals(List.of(0, 7, 6250, 10_000), java.util.stream.DoubleStream.of(0, 0.07, 62.5, 100).mapToObj(Releases::storedShare).toList());
        for (double share : new double[] {-1, 100.01, 0.123, Double.NaN}) {
            assertThrows(IllegalArgumentException.class, () -> Releases.storedShare(share));
        }
    }

    @Test
    void aCandidateGetsItsShareByKeyAndItsOwnRetentionAppliesToTheInstancesOnIt() throws Exception {
        Map<String, Object> soon = Map.of("after", "P5D", "do", "delete");
        Map<String, Object> late = Map.of("after", "P30D", "do", "delete");
        Map<String, Object> kept = Map.of("after", "P30D", "do", "delete", "keepAtLeast", Map.of("for", "P10D", "reason", "Accounting law"));
        try (var db = Fixture.throwawayDatabase();
                var atlas = JourneyAtlas.builder().journeys(List.of(order(1, Map.of("finished", kept, "abandoned", late))))
                        .candidates(List.of(order(2, Map.of("finished", soon, "abandoned", soon))))
                        .components(Fixture.components()).copy(Fixture.copy())
                        .service("orders.place", ctx -> Map.of()).provider("profile.lookup", ctx -> Map.of())
                        .databaseUrl(db.url()).open().sweepTimers(false).build();
                Connection c = Store.connect(db.url())) {
            assertEquals(List.of(new Release("T-1", 1, 2, 0, List.of())), atlas.releases());
            Release now = atlas.release("T-1", 50.6, "kim", "Try");
            assertEquals(50.6, now.share());
            assertEquals("Try", now.changes().getFirst().reason());
            atlas.start("T-1", Map.of(), "test", null, "device-7");
            String id = atlas.start("T-1", Map.of(), "test", null, "kim").id();
            assertEquals(List.of("device-7|2", "kim|1"), rows(c, "SELECT release_key, version FROM instances ORDER BY release_key"));
            assertThrows(IllegalArgumentException.class, () -> atlas.start("T-1", Map.of(), "test", null, ""));
            assertThrows(IllegalArgumentException.class, () -> atlas.release("T-1", 5, "", "x"));

            run(c, "UPDATE instances SET final = true, outcome = 'success', updated_at = to_char(now() - interval '6 days', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')");
            assertEquals(1, atlas.eraseInstance(id).postponed().size());
            run(c, "UPDATE instances SET erase_requested_at = NULL");
            atlas.engine().retain(null);
            assertEquals(List.of("1"), rows(c, "SELECT version FROM instances"));
            assertEquals(List.of("2"), rows(c, "SELECT version FROM past_instances"));
        }
    }
}
