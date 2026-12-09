package journeyatlas.engine;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/** The copy catalog: locale negotiation, lookup with channel variants, and view resolution. */
final class Copy {
    record Entry(Map<String, List<Icu.Node>> locales, Map<String, Map<String, List<Icu.Node>>> variants) {}

    record Opts(String locale, String channel, Map<String, Object> context) {}

    private final Map<String, Entry> entries = new HashMap<>();
    final List<String> errors = new ArrayList<>();
    private final String defaultLocale;

    Copy(List<Path> files, String defaultLocale) throws IOException {
        this.defaultLocale = defaultLocale;
        for (Path file : files) {
            Json.obj(Json.parse(Files.readString(file))).forEach((key, value) -> {
                Map<String, Object> entry = Json.obj(value);
                Map<String, List<Icu.Node>> locales = new HashMap<>();
                Map<String, Map<String, List<Icu.Node>>> variants = new HashMap<>();
                entry.forEach((locale, text) -> {
                    if (!locale.equals("variants")) parseInto(locales, locale, text, "copy " + key);
                });
                Json.objOrEmpty(entry.get("variants")).forEach((channel, byLocale) -> {
                    Map<String, List<Icu.Node>> parsed = new HashMap<>();
                    Json.obj(byLocale).forEach((locale, text) ->
                            parseInto(parsed, locale, text, "copy " + key + ".variants." + channel));
                    variants.put(channel, parsed);
                });
                entries.put(key, new Entry(locales, variants));
            });
        }
    }

    private void parseInto(Map<String, List<Icu.Node>> into, String locale, Object text, String label) {
        try {
            into.put(locale, Icu.parse((String) text));
        } catch (Icu.SyntaxError e) {
            errors.add(label + "." + locale + ": " + e.getMessage());
        }
    }

    boolean has(String key) {
        return entries.containsKey(key);
    }

    boolean hasLocale(String key, String locale) {
        Entry e = entries.get(key);
        return e != null && e.locales().containsKey(locale);
    }

    static List<String> parseAcceptLanguage(String header) {
        if (header == null) return List.of();
        record Tag(String tag, double q, int index) {}
        List<Tag> tags = new ArrayList<>();
        String[] parts = header.split(",");
        for (int index = 0; index < parts.length; index++) {
            String[] pieces = parts[index].trim().split(";");
            String tag = pieces[0].trim().toLowerCase(Locale.ROOT);
            double q = 1;
            for (int j = 1; j < pieces.length; j++) {
                String[] kv = pieces[j].trim().split("=", 2);
                if (kv.length == 2 && kv[0].trim().equals("q")) {
                    try {
                        q = Double.parseDouble(kv[1].trim());
                    } catch (NumberFormatException e) {
                        q = 0;
                    }
                }
            }
            if (!tag.isEmpty() && !tag.equals("*") && q > 0) tags.add(new Tag(tag, q, index));
        }
        tags.sort(Comparator.comparingDouble((Tag t) -> -t.q()).thenComparingInt(Tag::index));
        return tags.stream().map(Tag::tag).toList();
    }

    static String negotiate(String header, List<String> supported, String defaultLocale) {
        Map<String, String> lower = new HashMap<>();
        supported.forEach(s -> lower.put(s.toLowerCase(Locale.ROOT), s));
        for (String tag : parseAcceptLanguage(header)) {
            if (lower.containsKey(tag)) return lower.get(tag);
            String language = tag.split("-")[0];
            if (lower.containsKey(language)) return lower.get(language);
        }
        return supported.contains(defaultLocale) ? defaultLocale : supported.getFirst();
    }

    String text(Map<String, Object> ref, Opts opts) {
        String key = (String) ref.get("key");
        Entry entry = entries.get(key);
        List<Icu.Node> nodes = null;
        if (entry != null) {
            nodes = entry.variants().getOrDefault(opts.channel(), Map.of()).get(opts.locale());
            if (nodes == null) nodes = entry.locales().get(opts.locale());
            if (nodes == null) nodes = entry.locales().get(defaultLocale);
        }
        if (nodes == null) return key;
        Map<String, Object> args = new HashMap<>();
        Json.objOrEmpty(ref.get("args")).forEach((name, path) -> args.put(name, Json.getPath(opts.context(), (String) path)));
        return Icu.format(nodes, args);
    }

    /** Returns the view with every text prop replaced by its resolved copy. */
    Map<String, Object> resolveView(Map<String, Object> node, Schemas schemas, Opts opts) {
        Map<String, Object> schema = schemas.get((String) node.get("component"));
        Map<String, Object> specs = Json.objOrEmpty(schema.get("props"));
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("component", node.get("component"));
        if (node.get("props") instanceof Map<?, ?> props) {
            Map<String, Object> resolved = new LinkedHashMap<>();
            Json.obj(props).forEach((name, value) -> {
                Map<String, Object> spec = Json.obj(specs.get(name));
                if ("text".equals(spec.get("type"))) resolved.put(name, text(Json.obj(value), opts));
                else if (spec.get("component") != null) resolved.put(name, resolveView(Json.obj(value), schemas, opts));
                else resolved.put(name, Json.deepCopy(value));
            });
            out.put("props", resolved);
        }
        if (node.get("children") instanceof List<?> children) {
            out.put("children", children.stream().map(c -> (Object) resolveView(Json.obj(c), schemas, opts)).toList());
        }
        return out;
    }
}
