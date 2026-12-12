package journeyatlas.engine;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/** Component schemas and validation of view trees against them. */
final class Schemas {
    record Input(String bind, String type, boolean required) {}

    record Use(String name, String at) {}

    /** What validation collects from a view: errors, copy keys, button actions and input fields. */
    static final class Found {
        final List<String> errors = new ArrayList<>();
        final List<Use> copyKeys = new ArrayList<>();
        final List<Use> actions = new ArrayList<>();
        final List<Input> inputs = new ArrayList<>();
    }

    /** Every kept major version of each component, by name and then major. */
    private final Map<String, TreeMap<Integer, Map<String, Object>>> byName = new HashMap<>();
    /** Component schemas that could not be used, such as one without a name or version. */
    final List<String> errors = new ArrayList<>();

    /** Takes the host design system's component schemas, as their JSON files hold them. */
    Schemas(List<?> schemas) {
        for (int i = 0; i < schemas.size(); i++) {
            Object raw = schemas.get(i);
            String name = raw instanceof Map<?, ?> m && m.get("component") instanceof String n ? n : null;
            String at = name != null ? "component schema \"" + name + "\"" : "component schema #" + i;
            if (name == null || name.isEmpty()) {
                errors.add(at + ": needs a \"component\" name");
                continue;
            }
            Map<String, Object> schema = Json.obj(Json.deepCopy(raw));
            Integer major = null;
            if (schema.get("version") instanceof String version) {
                try {
                    major = Integer.parseInt(version.split("\\.")[0]);
                } catch (NumberFormatException e) {
                    major = null;
                }
            }
            if (major == null) {
                errors.add(at + ": \"version\" must be a semantic version, such as \"1.2.0\"");
                continue;
            }
            TreeMap<Integer, Map<String, Object>> majors = byName.computeIfAbsent(name, n -> new TreeMap<>());
            if (majors.containsKey(major)) {
                errors.add(at + ": version " + major + " is defined twice");
                continue;
            }
            List<String> problems = downgradeProblems(schema, major);
            if (!problems.isEmpty()) {
                for (String problem : problems) errors.add(at + ": " + problem);
                continue;
            }
            schema.put("major", major);
            majors.put(major, schema);
        }
    }

    /**
     * Reads {@code Journey-Components}, such as "Button@1, Form@3", into each name's majors. Entries
     * without a major are left out; no header is null.
     */
    static Map<String, Set<Integer>> parseAppComponents(String header) {
        if (header == null || header.isBlank()) return null;
        Map<String, Set<Integer>> app = new HashMap<>();
        for (String entry : header.split(",")) {
            String[] parts = entry.trim().split("@", 2);
            if (parts.length != 2 || parts[0].isEmpty()) continue;
            try {
                app.computeIfAbsent(parts[0], n -> new java.util.HashSet<>()).add(Integer.parseInt(parts[1]));
            } catch (NumberFormatException e) {
                // Not a major version: left out.
            }
        }
        return app;
    }

    /**
     * The components of a view, as {@code Name@major}, that the app does not have: after fitting, a
     * step with any of them cannot be drawn there, and is sent as a fallback.
     */
    List<String> missing(Map<String, Object> node, Map<String, Set<Integer>> app) {
        java.util.TreeSet<String> out = new java.util.TreeSet<>();
        collectMissing(node, app, out);
        return List.copyOf(out);
    }

    private void collectMissing(Object value, Map<String, Set<Integer>> app, java.util.TreeSet<String> out) {
        if (!(value instanceof Map<?, ?> raw) || !(raw.get("component") instanceof String ref)) return;
        Map<String, Object> schema = get(ref);
        if (schema == null) return;
        String name = nameOf(ref);
        int major = (Integer) schema.get("major");
        if (!app.getOrDefault(name, Set.of()).contains(major)) out.add(name + "@" + major);
        Map<String, Object> specs = Json.objOrEmpty(schema.get("props"));
        Json.objOrEmpty(raw.get("props")).forEach((prop, v) -> {
            if (specs.get(prop) instanceof Map<?, ?> spec && spec.get("component") != null) collectMissing(v, app, out);
        });
        if (raw.get("children") instanceof List<?> children) for (Object child : children) collectMissing(child, app, out);
    }

    /**
     * The view as an app with only {@code app}'s versions can draw it. Nested components and children
     * come first; then each node at a major the app lacks steps down one major at a time with its
     * schema's downgrade, until it reaches one the app has, and the result is checked against that
     * version's schema. A node that cannot get there, or a component the app does not have at all,
     * stays as it is. Copy is resolved afterwards, by the version each node ends up in.
     */
    Map<String, Object> fit(Map<String, Object> node, Map<String, Set<Integer>> app) {
        String ref = (String) node.get("component");
        Map<String, Object> schema = ref == null ? null : get(ref);
        if (schema == null) return node;
        Map<String, Object> specs = Json.objOrEmpty(schema.get("props"));
        Map<String, Object> out = new java.util.LinkedHashMap<>(node);
        if (node.get("props") instanceof Map<?, ?> props) {
            Map<String, Object> fitted = new java.util.LinkedHashMap<>();
            Json.obj(props).forEach((name, value) -> {
                boolean nested = specs.get(name) instanceof Map<?, ?> spec && spec.get("component") != null
                        && value instanceof Map<?, ?> v && v.get("component") instanceof String;
                fitted.put(name, nested ? fit(Json.obj(value), app) : value);
            });
            out.put("props", fitted);
        }
        if (node.get("children") instanceof List<?> children) {
            out.put("children", children.stream().map(c -> c instanceof Map<?, ?> ? (Object) fit(Json.obj(c), app) : c).toList());
        }
        String name = nameOf(ref);
        Set<Integer> has = app.get(name);
        if (has == null || has.contains((Integer) schema.get("major"))) return out;
        Map<String, Object> current = out;
        Map<String, Object> version = schema;
        while (!has.contains((Integer) version.get("major"))) {
            if (!(version.get("downgrade") instanceof Map<?, ?> step) || !(step.get("to") instanceof Number to)) return out;
            Map<String, Object> older = byName.get(name).get(to.intValue());
            if (older == null) return out;
            current = applyDowngrade(current, Json.obj(step), name + "@" + to.intValue());
            version = older;
        }
        Found found = new Found();
        validate(current, "view", found);
        return found.errors.isEmpty() ? current : out;
    }

    private static Map<String, Object> applyDowngrade(Map<String, Object> node, Map<String, Object> step, String component) {
        List<Object> drop = step.get("drop") instanceof List<?> l ? Json.list(l) : List.of();
        Map<String, Object> rename = Json.objOrEmpty(step.get("rename"));
        Map<String, Object> values = Json.objOrEmpty(step.get("values"));
        Map<String, Object> out = new java.util.LinkedHashMap<>(node);
        out.put("component", component);
        if (node.get("props") instanceof Map<?, ?> props) {
            Map<String, Object> next = new java.util.LinkedHashMap<>();
            Json.obj(props).forEach((name, value) -> {
                if (drop.contains(name)) return;
                Object mapped = value instanceof String v && values.get(name) instanceof Map<?, ?> m ? m.get(v) : null;
                next.put(rename.get(name) instanceof String renamed ? renamed : name, mapped != null ? mapped : value);
            });
            out.put("props", next);
        }
        return out;
    }

    /** What is wrong with a schema's downgrade, checked when the schemas load. */
    private static List<String> downgradeProblems(Map<String, Object> schema, int major) {
        if (!schema.containsKey("downgrade")) return List.of();
        if (!(schema.get("downgrade") instanceof Map<?, ?> raw)) return List.of("\"downgrade\" must be an object");
        Map<String, Object> step = Json.obj(raw);
        if (step.containsKey("none")) {
            return step.get("none") instanceof String why && !why.isEmpty() ? List.of() : List.of("\"downgrade.none\" must say why");
        }
        List<String> out = new ArrayList<>();
        if (!(step.get("to") instanceof Number to) || to.intValue() != major - 1) {
            out.add("\"downgrade.to\" must be " + (major - 1) + ", the major version before");
        }
        Map<String, Object> props = Json.objOrEmpty(schema.get("props"));
        Json.objOrEmpty(step.get("rename")).forEach((from, to) -> {
            if (!props.containsKey(from)) out.add("\"downgrade.rename\" names \"" + from + "\", which is not a prop");
            if (!(to instanceof String t) || t.isEmpty()) out.add("\"downgrade.rename." + from + "\" must be a prop name");
        });
        for (Object name : step.get("drop") instanceof List<?> l ? l : List.of()) {
            if (!(props.get(name) instanceof Map<?, ?> spec)) {
                out.add("\"downgrade.drop\" names \"" + name + "\", which is not a prop");
            } else if ("action".equals(spec.get("type")) || "bind".equals(name)
                    || ("text".equals(spec.get("type")) && Boolean.TRUE.equals(spec.get("required")))) {
                out.add("\"downgrade.drop\" cannot drop \"" + name + "\": an action, a bind or required text changes what the person sees or does");
            }
        }
        Json.objOrEmpty(step.get("values")).forEach((name, map) -> {
            if (!(props.get(name) instanceof Map<?, ?> spec) || !(spec.get("enum") instanceof List<?> allowed)) {
                out.add("\"downgrade.values\" names \"" + name + "\", which is not an enum prop");
            } else {
                for (String value : Json.objOrEmpty(map).keySet()) {
                    if (!allowed.contains(value)) out.add("\"downgrade.values." + name + "\" maps \"" + value + "\", which " + name + " does not take");
                }
            }
        });
        return out;
    }

    static String nameOf(String ref) {
        return ref.split("@", 2)[0];
    }

    static Integer majorOf(String ref) {
        String[] parts = ref.split("@", 2);
        return parts.length == 2 ? Integer.valueOf(parts[1]) : null;
    }

    /** Looks up by reference: "Form@3" is that major version, and "Button" the latest one kept. */
    Map<String, Object> get(String ref) {
        TreeMap<Integer, Map<String, Object>> majors = byName.get(nameOf(ref));
        if (majors == null || majors.isEmpty()) return null;
        Integer major = majorOf(ref);
        return major == null ? majors.lastEntry().getValue() : majors.get(major);
    }

    void validate(Object value, String path, Found found) {
        if (!(value instanceof Map) || !(Json.obj(value).get("component") instanceof String ref)) {
            found.errors.add(path + ": must be a component with a \"component\" name");
            return;
        }
        Map<String, Object> node = Json.obj(value);
        for (String key : node.keySet()) {
            if (!Set.of("component", "props", "children").contains(key)) found.errors.add(path + ": unknown key \"" + key + "\"");
        }
        String name = nameOf(ref);
        TreeMap<Integer, Map<String, Object>> majors = byName.get(name);
        if (majors == null) {
            found.errors.add(path + ": unknown component \"" + name + "\"");
            return;
        }
        Map<String, Object> schema = get(ref);
        if (schema == null) {
            String kept = String.join(", ", majors.descendingMap().values().stream().map(s -> (String) s.get("version")).toList());
            found.errors.add(path + ": " + ref + " is not available; the versions kept are " + kept);
            return;
        }
        Object propsValue = node.getOrDefault("props", Map.of());
        if (!(propsValue instanceof Map)) {
            found.errors.add(path + ".props: must be an object");
            return;
        }
        Map<String, Object> props = Json.obj(propsValue);
        Map<String, Object> specs = Json.objOrEmpty(schema.get("props"));
        specs.forEach((prop, spec) -> {
            if (Boolean.TRUE.equals(Json.obj(spec).get("required")) && !props.containsKey(prop)) {
                found.errors.add(path + ".props." + prop + ": required by " + name);
            }
        });
        props.forEach((prop, propValue) -> {
            String at = path + ".props." + prop;
            if (!specs.containsKey(prop)) found.errors.add(at + ": " + name + " has no prop \"" + prop + "\"");
            else validateProp(propValue, Json.obj(specs.get(prop)), at, found);
        });
        if (schema.get("input") instanceof Map<?, ?> input && props.get("bind") instanceof String bind) {
            found.inputs.add(new Input(bind, (String) input.get("type"), Boolean.TRUE.equals(props.get("required"))));
        }
        Object childrenValue = node.getOrDefault("children", List.of());
        if (!(childrenValue instanceof List<?> children)) {
            found.errors.add(path + ".children: must be an array");
            return;
        }
        if (!(schema.get("children") instanceof Map<?, ?> rulesMap)) {
            if (!children.isEmpty()) found.errors.add(path + ".children: " + name + " takes no children");
            return;
        }
        Map<String, Object> rules = Json.obj(rulesMap);
        List<Object> allowed = rules.get("allowed") instanceof List<?> l ? Json.list(l) : List.of();
        int min = rules.get("min") instanceof Number n ? n.intValue() : 0;
        if (children.size() < min) found.errors.add(path + ".children: " + name + " needs at least " + min);
        if (rules.get("max") instanceof Number max && children.size() > max.intValue()) {
            found.errors.add(path + ".children: " + name + " takes at most " + max);
        }
        for (int i = 0; i < children.size(); i++) {
            String at = path + ".children[" + i + "]";
            Object child = children.get(i);
            if (child instanceof Map<?, ?> m && m.get("component") instanceof String childRef
                    && !allowed.contains(nameOf(childRef))) {
                found.errors.add(at + ": " + name + " does not allow " + nameOf(childRef));
            }
            validate(child, at, found);
        }
    }

    private void validateProp(Object value, Map<String, Object> spec, String at, Found found) {
        if (spec.get("component") instanceof String expected) {
            if (value instanceof Map<?, ?> m && m.get("component") instanceof String ref && !nameOf(ref).equals(expected)) {
                found.errors.add(at + ": must be a " + expected);
                return;
            }
            validate(value, at, found);
            return;
        }
        String type = String.valueOf(spec.get("type"));
        switch (type) {
            case "text" -> {
                if (!(value instanceof Map<?, ?> m) || !(m.get("key") instanceof String key)) {
                    found.errors.add(at + ": must be a copy key, such as { \"key\": \"...\" }");
                } else if (m.containsKey("args") && !(m.get("args") instanceof Map<?, ?> args
                        && args.values().stream().allMatch(v -> v instanceof String))) {
                    found.errors.add(at + ".args: must map argument names to context paths");
                } else {
                    found.copyKeys.add(new Use(key, at));
                }
            }
            case "action" -> {
                if (value instanceof String action) found.actions.add(new Use(action, at));
                else found.errors.add(at + ": must be an action name");
            }
            case "string" -> {
                if (!(value instanceof String s)) found.errors.add(at + ": must be a string");
                else if (spec.get("enum") instanceof List<?> options && !options.contains(s)) {
                    found.errors.add(at + ": must be one of " + String.join(", ", options.stream().map(String::valueOf).toList()));
                }
            }
            case "boolean" -> {
                if (!(value instanceof Boolean)) found.errors.add(at + ": must be a boolean");
            }
            case "number" -> {
                if (!(value instanceof Number)) found.errors.add(at + ": must be a number");
            }
            case "array" -> {
                if (!(value instanceof List<?> l)) found.errors.add(at + ": must be an array");
                else if ("string".equals(spec.get("items")) && !l.stream().allMatch(v -> v instanceof String)) {
                    found.errors.add(at + ": must be an array of strings");
                }
            }
            default -> found.errors.add(at + ": schema uses unknown type \"" + type + "\"");
        }
    }
}
