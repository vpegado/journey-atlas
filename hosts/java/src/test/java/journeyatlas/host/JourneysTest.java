package journeyatlas.host;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.HashMap;
import java.util.List;
import org.junit.jupiter.api.Test;

class JourneysTest {
    @Test
    void repositoryJourneysCompile() {
        var defs = Application.definitions(Config.load(new HashMap<>()));
        assertEquals(List.of(), defs.validate());
        assertEquals(List.of("J-014", "J-015"), defs.journeyIds());
    }
}
