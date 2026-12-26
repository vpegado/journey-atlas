package journeyatlas.engine;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;

/**
 * How long a journey's instances are kept after their last event, and what happens then. Abandoned
 * ones ended in the outcome {@code abandoned}, or still run with nothing left that would move them on.
 * See "Retention" in engines/README.md.
 */
record Retention(Rule finished, Rule abandoned) {
    /** What happens this many milliseconds after the last event: the marked values are removed, or all of the instance. */
    record Rule(long after, boolean redact) {}

    /** A journey's retention; null when it has none, and its instances are kept for good. */
    static Retention check(Map<String, Object> raw, List<Marks.Mark> marks, Consumer<String> err) {
        if (!raw.containsKey("retention")) return null;
        Map<String, Object> r = Json.objOrEmpty(raw.get("retention"));
        if (!r.keySet().equals(Set.of("finished", "abandoned"))) {
            err.accept("retention must say what happens to \"finished\" and to \"abandoned\" instances");
            return null;
        }
        return new Retention(rule("finished", r, marks, err), rule("abandoned", r, marks, err));
    }

    private static Rule rule(String kind, Map<String, Object> retention, List<Marks.Mark> marks, Consumer<String> err) {
        Map<String, Object> r = Json.objOrEmpty(retention.get(kind));
        Long after = Durations.parse(r.get("after"));
        if (after == null || after == 0) err.accept("retention." + kind + ".after: \"" + r.get("after") + "\" is not a supported ISO 8601 duration above zero");
        Object what = r.get("do");
        if (!"delete".equals(what) && !"redact".equals(what)) err.accept("retention." + kind + ".do: must be \"delete\" or \"redact\"");
        if ("redact".equals(what) && marks.isEmpty()) {
            err.accept("retention." + kind + ".do: \"redact\" needs \"data\", which marks the values to remove");
        }
        return new Rule(after == null ? 0 : after, "redact".equals(what));
    }
}
