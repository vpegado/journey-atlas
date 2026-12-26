package journeyatlas.engine;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Consumer;

/**
 * Which context values are personal or sensitive, as a journey's {@code data} marks them, and what a
 * step's answer leaves out because of it. See "Personal and sensitive data" in engines/README.md.
 */
final class Marks {
    /** Ordered from the least to the most strict. */
    enum Level {
        PERSONAL,
        SENSITIVE;

        final String text = name().toLowerCase(java.util.Locale.ROOT);
    }

    /** A context path a journey marks, which covers everything inside it. */
    record Mark(String path, Level level) {}

    /** A context path left out of a step's answer, except for the paths inside it that the step names. */
    record Withheld(String path, List<String> except) {}

    private Marks() {}

    /** A journey's marks: none when it has no {@code data}. */
    static List<Mark> check(Map<String, Object> raw, Consumer<String> err) {
        if (!raw.containsKey("data")) return List.of();
        if (!(raw.get("data") instanceof Map<?, ?> data)) {
            err.accept("data must map context paths to \"personal\" or \"sensitive\"");
            return List.of();
        }
        Set<String> declared = Json.objOrEmpty(raw.get("context")).keySet();
        List<Mark> marks = new ArrayList<>();
        Json.obj(data).forEach((path, value) -> {
            Level level = null;
            for (Level l : Level.values()) if (l.text.equals(value)) level = l;
            if (level == null) err.accept("data: \"" + path + "\" must be \"personal\" or \"sensitive\"");
            else if (List.of(path.split("\\.", -1)).contains("")) err.accept("data: \"" + path + "\" is not a context path");
            else if (!declared.contains(first(path))) err.accept("data: \"" + path + "\" is not in this journey's context");
            else marks.add(new Mark(path, level));
        });
        for (Mark m : marks) {
            if (m.level() != Level.PERSONAL) continue;
            marks.stream().filter(o -> o.level() == Level.SENSITIVE && inside(m.path(), o.path())).findFirst().ifPresent(o ->
                    err.accept("data: \"" + m.path() + "\" is personal, but it is inside \"" + o.path() + "\", which is sensitive"));
        }
        return List.copyOf(marks);
    }

    /** What a step with this view leaves out of the context it answers with: the sensitive values the view does not name. */
    static List<Withheld> withheldBy(List<Mark> marks, Map<String, Object> view, Collection<String> contextKeys) {
        Set<String> used = new LinkedHashSet<>();
        pathsIn(view, contextKeys, used);
        return marks.stream()
                .filter(m -> m.level() == Level.SENSITIVE && used.stream().noneMatch(u -> inside(m.path(), u)))
                .map(m -> new Withheld(m.path(), used.stream().filter(u -> inside(u, m.path())).toList()))
                .toList();
    }

    /**
     * Adds the context paths a view names. Component schemas do not say which props are paths, so every
     * string that could be one counts: at worst, a value is sent that the step does not show.
     */
    private static void pathsIn(Object value, Collection<String> contextKeys, Set<String> into) {
        if (value instanceof String s) {
            if (contextKeys.contains(first(s))) into.add(s);
        } else if (value instanceof List<?> list) {
            list.forEach(v -> pathsIn(v, contextKeys, into));
        } else if (value instanceof Map<?, ?> node && node.get("component") instanceof String) {
            Json.objOrEmpty(node.get("props")).values().forEach(v -> pathsIn(v, contextKeys, into));
            pathsIn(node.get("children"), contextKeys, into);
        }
        // Copy is resolved by the engine, so what its arguments name is in the text already.
    }

    /** The context without what is withheld. The one given is not changed. */
    static Map<String, Object> withhold(Map<String, Object> context, List<Withheld> withheld) {
        if (withheld.isEmpty()) return context;
        Map<String, Object> out = Json.obj(Json.deepCopy(context));
        for (Withheld w : withheld) {
            remove(out, List.of(w.path().split("\\.")));
            for (String path : w.except()) {
                Object value = Json.getPath(context, path);
                if (value != null) Json.setPath(out, path, Json.deepCopy(value));
            }
        }
        return out;
    }

    /** The context without any marked value, as a redacted instance keeps it. */
    static Map<String, Object> redacted(Map<String, Object> context, List<Mark> marks) {
        return withhold(context, marks.stream().map(m -> new Withheld(m.path(), List.of())).toList());
    }

    /** A path that leads into a list or a plain value removes all of it, since the mark is about something in there. */
    private static void remove(Map<String, Object> obj, List<String> path) {
        if (path.size() > 1 && obj.get(path.get(0)) instanceof Map<?, ?> inner) remove(Json.obj(inner), path.subList(1, path.size()));
        else obj.remove(path.get(0));
    }

    /**
     * Values a journey copies to another, {@code to → from}, whose mark would be lost on the way: each
     * must be marked at least as strictly where it arrives.
     */
    static void lost(Map<String, String> mapping, List<Mark> from, Journey receiver, String at, Consumer<String> err) {
        new TreeMap<>(mapping).forEach((target, source) -> {
            Map<String, Level> needed = new TreeMap<>();
            for (Mark m : from) {
                String arrives;
                if (inside(source, m.path())) arrives = target;
                else if (inside(m.path(), source)) arrives = target + m.path().substring(source.length());
                else continue;
                needed.merge(arrives, m.level(), (a, b) -> a.compareTo(b) >= 0 ? a : b);
            }
            needed.forEach((path, level) -> {
                if (receiver.marks().stream().anyMatch(t -> t.level().compareTo(level) >= 0 && inside(path, t.path()))) return;
                err.accept(at + ": \"" + path + "\" gets a value marked " + level.text + ", so " + receiver.id() + " must mark it " + level.text + " too");
            });
        });
    }

    private static boolean inside(String path, String outer) {
        return path.equals(outer) || path.startsWith(outer + ".");
    }

    private static String first(String path) {
        return path.split("\\.", 2)[0];
    }
}
