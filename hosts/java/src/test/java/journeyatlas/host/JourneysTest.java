package journeyatlas.host;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class JourneysTest {
    @Test
    void repositoryJourneysCompile() {
        var defs = Application.definitions(Config.load(new HashMap<>()));
        assertEquals(List.of(), defs.validate());
        assertEquals(List.of("J-014", "J-015", "J-016", "J-017", "J-018", "J-019"), defs.journeyIds());
    }

    @Test
    @SuppressWarnings("unchecked")
    void oldestSupportedAppsCanDrawEveryStepAndAnOlderOneHoldsAJourneyBack() {
        Config config = Config.load(new HashMap<>());
        var defs = Application.definitions(config);
        Map<String, Object> supported = ReleaseOrder.readSupported(config.supportedApps());
        assertEquals(List.of(), ReleaseOrder.check(defs, supported));

        // An app with no Form: every step with a form in a journey for that platform is held back; J-015 is web only.
        var ios = (Map<String, Object>) ((Map<String, Object>) supported.get("platforms")).get("ios");
        var components = ((List<String>) ios.get("components")).stream().filter(c -> !c.startsWith("Form@")).toList();
        Map<String, Object> old = Map.of("platforms", Map.of("ios", Map.of("oldest", "0.9.0", "components", components)));
        List<String> errors = ReleaseOrder.check(defs, old);
        assertFalse(errors.isEmpty());
        assertTrue(errors.stream().allMatch(e -> e.matches("^J-01[4679] .*")
                && e.contains(" on ios: the oldest supported app (0.9.0) cannot draw Form@3")), String.join("\n", errors));
        assertTrue(errors.stream().anyMatch(e -> e.startsWith("J-014 add-client on ios")), String.join("\n", errors));
        // Accepting a step's fallback lets it through.
        Map<String, Object> accepted = Map.of("platforms", old.get("platforms"), "accepted", Map.of("J-014.add-client", "shown on the web until 1.2"));
        assertEquals(errors.size() - 1, ReleaseOrder.check(defs, accepted).size());
    }
}
