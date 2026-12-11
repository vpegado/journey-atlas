package journeyatlas.engine;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.json.JsonMapper;

/** JSON as plain maps and lists, plus dotted context paths and deep merge. */
public final class Json {
    private static final JsonMapper MAPPER = JsonMapper.builder().build();

    private Json() {}

    /** Parses JSON into maps, lists, strings, numbers, booleans and null. */
    public static Object parse(String text) {
        return MAPPER.readValue(text, Object.class);
    }

    public static String write(Object value) {
        return MAPPER.writeValueAsString(value);
    }

    @SuppressWarnings("unchecked")
    static Map<String, Object> obj(Object value) {
        return (Map<String, Object>) value;
    }

    @SuppressWarnings("unchecked")
    static List<Object> list(Object value) {
        return (List<Object>) value;
    }

    static Map<String, Object> objOrEmpty(Object value) {
        return value instanceof Map ? obj(value) : Map.of();
    }

    /** The value at a dotted path such as {@code client.email}, or null. */
    public static Object getPath(Object obj, String path) {
        Object cur = obj;
        for (String part : path.split("\\.", -1)) {
            if (!(cur instanceof Map<?, ?> m)) return null;
            cur = m.get(part);
        }
        return cur;
    }

    /** Sets a value at a dotted path in place, creating objects on the way. */
    static void setPath(Map<String, Object> obj, String path, Object value) {
        String[] parts = path.split("\\.", -1);
        Map<String, Object> cur = obj;
        for (int i = 0; i < parts.length - 1; i++) {
            Object next = cur.get(parts[i]);
            if (!(next instanceof Map)) {
                next = new LinkedHashMap<String, Object>();
                cur.put(parts[i], next);
            }
            cur = obj(next);
        }
        cur.put(parts[parts.length - 1], value);
    }

    static Object deepCopy(Object value) {
        if (value instanceof Map<?, ?> m) {
            Map<String, Object> out = new LinkedHashMap<>();
            m.forEach((k, v) -> out.put((String) k, deepCopy(v)));
            return out;
        }
        if (value instanceof List<?> l) {
            List<Object> out = new ArrayList<>();
            l.forEach(v -> out.add(deepCopy(v)));
            return out;
        }
        return value;
    }

    /** Objects merge key by key; anything else, lists included, replaces. */
    static Object deepMerge(Object base, Object patch) {
        if (!(base instanceof Map) || !(patch instanceof Map)) return patch;
        Map<String, Object> out = new LinkedHashMap<>(obj(base));
        obj(patch).forEach((k, v) -> out.put(k, out.containsKey(k) ? deepMerge(out.get(k), v) : v));
        return out;
    }

    static boolean isBlank(Object value) {
        return value == null
                || (value instanceof String s && s.isBlank())
                || (value instanceof List<?> l && l.isEmpty());
    }
}
