package journeyatlas.engine;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;

/**
 * What the journey editor reads and checks drafts with; see "Authoring" in engines/README.md.
 * Nothing here changes a file, a journey, the database or an instance.
 */
final class Authoring {
    record Draft(Journey journey, Copy copy, List<String> errors) {}

    private final Map<String, Journey> journeys;
    private final Schemas schemas;
    private final Registry registry;
    private final List<Object> components;
    private final List<Object> catalogs;
    private final String defaultLocale;
    private final List<JourneyAtlas.SourceFile> copySources;
    private final Object supportedApps;
    private final Map<String, JourneyAtlas.SourceFile> sourceById = new LinkedHashMap<>();

    Authoring(Map<String, Journey> journeys, Schemas schemas, Registry registry, List<Object> components, List<Object> catalogs,
            String defaultLocale, List<JourneyAtlas.SourceFile> journeySources, List<JourneyAtlas.SourceFile> copySources, Object supportedApps) {
        this.journeys = journeys;
        this.schemas = schemas;
        this.registry = registry;
        this.components = List.copyOf(components);
        this.catalogs = List.copyOf(catalogs);
        this.defaultLocale = defaultLocale;
        this.copySources = List.copyOf(copySources);
        this.supportedApps = supportedApps;
        for (JourneyAtlas.SourceFile source : journeySources) {
            try {
                if (Json.parse(source.text()) instanceof Map<?, ?> raw && raw.get("id") instanceof String id && journeys.containsKey(id)) {
                    sourceById.put(id, source);
                }
            } catch (RuntimeException e) {
                // Not JSON: compiling has already refused it.
            }
        }
    }

    /** The file a loaded journey was read from, or null when the host gave none. */
    JourneyAtlas.SourceFile source(String id) {
        return sourceById.get(id);
    }

    List<JourneyAtlas.SourceFile> copySources() {
        return copySources;
    }

    /** Everything a draft may use. */
    Map<String, Object> options() {
        TreeSet<String> refs = new TreeSet<>();
        for (Journey j : journeys.values()) {
            if (j.raw().get("context") instanceof Map<?, ?> context) {
                for (Object value : context.values()) {
                    if (value instanceof Map<?, ?> m && m.get("$ref") instanceof String ref) refs.add(ref);
                }
            }
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("components", components);
        out.put("guards", new ArrayList<>(new TreeSet<>(registry.guards().keySet())));
        out.put("services", new ArrayList<>(new TreeSet<>(registry.services().keySet())));
        out.put("providers", new ArrayList<>(new TreeSet<>(registry.providers().keySet())));
        out.put("contextRefs", new ArrayList<>(refs));
        out.put("supported", supportedApps);
        return out;
    }

    /**
     * A draft journey compiled as at startup, against the loaded schemas and handlers, with the loaded
     * copy and the draft's copy entries over it.
     */
    Draft compile(Object journey, Object draftCopy) {
        List<Object> all = new ArrayList<>(catalogs);
        if (draftCopy != null) all.add(draftCopy);
        Copy copy = new Copy(all, defaultLocale);
        JourneyCompiler.Result result = new JourneyCompiler(schemas, copy, registry).compile(journey);
        List<String> errors = new ArrayList<>(copy.errors);
        errors.addAll(result.errors());
        if (result.journey() != null) {
            // A draft may go on to a loaded journey, or to itself, and its path must not be another journey's.
            Map<String, Journey> with = new java.util.LinkedHashMap<>(journeys);
            with.put(result.journey().id(), result.journey());
            errors.addAll(JourneyCompiler.tierErrors(result.journey()));
            errors.addAll(JourneyCompiler.pathErrors(result.journey(), with));
            errors.addAll(JourneyCompiler.thenErrors(result.journey(), with));
            errors.addAll(JourneyCompiler.callErrors(result.journey(), with));
        }
        if (!errors.isEmpty() || result.journey() == null) return new Draft(null, null, errors);
        return new Draft(result.journey(), copy, List.of());
    }
}
