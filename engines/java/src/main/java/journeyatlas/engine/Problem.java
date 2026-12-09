package journeyatlas.engine;

import java.util.LinkedHashMap;
import java.util.Map;

/** An RFC 9457 problem, thrown by the engine and rendered by the controller. */
final class Problem extends RuntimeException {
    final int status;
    final String slug;
    final String title;
    final String detail;
    final Map<String, Object> extra;

    Problem(int status, String slug, String title, String detail) {
        this(status, slug, title, detail, Map.of());
    }

    Problem(int status, String slug, String title, String detail, Map<String, Object> extra) {
        super(title + ": " + detail);
        this.status = status;
        this.slug = slug;
        this.title = title;
        this.detail = detail;
        this.extra = extra;
    }

    Map<String, Object> toMap() {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("type", "https://atlas.example.com/problems/" + slug);
        m.put("title", title);
        m.put("status", status);
        if (detail != null) m.put("detail", detail);
        m.putAll(extra);
        return m;
    }

    /** If-Match did not match: the controller answers 412 with the current representation. */
    static final class PreconditionFailed extends RuntimeException {
        final Instance instance;

        PreconditionFailed(Instance instance) {
            super("precondition failed");
            this.instance = instance;
        }
    }
}
