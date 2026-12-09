package journeyatlas.engine;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class UnitsTest {
    private static String fmt(String text, Map<String, Object> args) {
        return Icu.format(Icu.parse(text), args);
    }

    @Test
    void icuSubset() {
        String msg = "{n, plural, =0 {none} one {# file} other {# files}} for {who}";
        assertEquals("none for Kim", fmt(msg, Map.of("n", 0, "who", "Kim")));
        assertEquals("1 file for Kim", fmt(msg, Map.of("n", 1, "who", "Kim")));
        assertEquals("2.5 files for {who}", fmt(msg, Map.of("n", 2.5)));
        assertEquals("12500 files for {who}", fmt(msg, Map.of("n", 12500.0)));
        assertEquals("It's A", fmt("It's {x, select, a {A} other {B}}", Map.of("x", "a")));
        assertThrows(Icu.SyntaxError.class, () -> Icu.parse("{n, plural, one {x}}"));
        assertThrows(Icu.SyntaxError.class, () -> Icu.parse("{n, number}"));
        assertThrows(Icu.SyntaxError.class, () -> Icu.parse("{n"));
    }

    @Test
    void localeNegotiation() {
        assertEquals("sv", Copy.negotiate("sv-SE, sv;q=0.9, en;q=0.5", List.of("en", "sv"), "en"));
        assertEquals("en", Copy.negotiate("fi, *;q=0.1", List.of("en", "sv"), "en"));
        assertEquals("sv", Copy.negotiate(null, List.of("sv"), "en"));
        assertEquals("sv", Copy.negotiate("en;q=0, sv", List.of("en", "sv"), "en"));
    }

    @Test
    void durations() {
        assertEquals(30L * 86_400_000, Durations.parse("P30D"));
        assertEquals(1500L, Durations.parse("PT1.5S"));
        assertEquals(7L * 86_400_000 + 7_200_000, Durations.parse("P1WT2H"));
        for (Object bad : new Object[] {"P1M", "P1Y", "P", "PT", "30D", 7}) assertNull(Durations.parse(bad), String.valueOf(bad));
    }

    @Test
    void repositoryJourneysCompile() throws Exception {
        Config config = Config.load(new HashMap<>());
        Copy copy = new Copy(config.copyFiles(), "en");
        JourneyCompiler compiler = new JourneyCompiler(new Schemas(config.schemaDir()), copy);
        JourneyCompiler.Result r = compiler.compile(Json.parse(Files.readString(config.journeyDirs().getFirst().resolve("J-014.json"))));
        assertEquals(List.of(), r.errors());
        Journey j = r.journey();
        assertEquals("add-client", j.initial());
        assertEquals(List.of(new Journey.Timer("timeout", 30L * 86_400_000, "abandoned")), j.timers());
        assertEquals(List.of("client.name", "client.email"),
                j.states().get("add-client").inputs().stream().map(Schemas.Input::bind).toList());
        assertTrue(copy.errors.isEmpty());
    }
}
