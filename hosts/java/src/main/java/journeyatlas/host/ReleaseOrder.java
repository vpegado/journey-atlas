package journeyatlas.host;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import journeyatlas.engine.JourneyAtlas;
import journeyatlas.engine.Json;

/**
 * Release order: a journey step that the oldest supported app would get as a fallback, even with
 * every downgrade, fails validation unless supported.json accepts it. See "Release order" in
 * docs/design/Component versions.md; every host in this repository checks the same.
 */
final class ReleaseOrder {
    private ReleaseOrder() {}

    @SuppressWarnings("unchecked")
    static Map<String, Object> readSupported(Path path) {
        try {
            return (Map<String, Object>) Json.parse(Files.readString(path));
        } catch (IOException e) {
            throw new IllegalStateException("cannot read " + path, e);
        }
    }

    /** One error per step and platform the oldest supported app cannot draw, unless accepted. */
    @SuppressWarnings("unchecked")
    static List<String> check(JourneyAtlas.Builder defs, Map<String, Object> supported) {
        Map<String, Object> accepted = (Map<String, Object>) supported.getOrDefault("accepted", Map.of());
        List<String> errors = new ArrayList<>();
        var platforms = new TreeMap<>((Map<String, Object>) supported.get("platforms"));
        for (var platform : platforms.entrySet()) {
            Map<String, Object> app = (Map<String, Object>) platform.getValue();
            for (var step : defs.unreachable(platform.getKey(), (List<String>) app.get("components"))) {
                if (accepted.containsKey(step.journey() + "." + step.state())) continue;
                errors.add(step.journey() + (step.candidate() ? " candidate " : " ") + step.state() + " on " + platform.getKey() + ": the oldest supported app ("
                        + app.get("oldest") + ") cannot draw " + String.join(", ", step.components())
                        + ", even with a downgrade; wait for the apps, or accept the fallback in supported.json");
            }
        }
        return errors;
    }
}
