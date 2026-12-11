package journeyatlas.engine;

import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;

/**
 * A host of the engine's own, for its tests: a three-component design system, copy and two
 * journeys, given as values rather than files, and a throwaway database on the local Postgres
 * (engines/postgres.sh start), or on the server in DATABASE_URL.
 */
final class Fixture {
    private Fixture() {}

    static List<Object> components() {
        return Json.list(Json.parse("""
            [
              { "component": "Page", "version": "1.0.0", "props": { "title": { "type": "text", "required": true } },
                "children": { "allowed": ["Field", "Action"] } },
              { "component": "Field", "version": "2.0.0", "input": { "type": "string" },
                "props": { "bind": { "type": "string", "required": true }, "label": { "type": "text", "required": true },
                           "required": { "type": "boolean" } } },
              { "component": "Action", "version": "1.1.0",
                "props": { "label": { "type": "text", "required": true }, "action": { "type": "action", "required": true } } }
            ]"""));
    }

    static List<Object> copy() {
        return List.of(Json.parse("""
            {
              "edit.title": { "en": "Your name" }, "name.label": { "en": "Name" }, "save": { "en": "Save" },
              "review.title": { "en": "Hello, {name}" }, "send": { "en": "Send" },
              "offline.title": { "en": "The profile service is not answering" }, "retry": { "en": "Try again" },
              "done.title": { "en": "Sent" }, "waiting.title": { "en": "Number {position} in the queue" },
              "cancel": { "en": "Cancel" }, "over.title": { "en": "Over" }
            }"""));
    }

    /** Edit a name, load the profile for it on review, then place an order. */
    static Map<String, Object> order() {
        return Json.obj(Json.parse("""
            {
              "id": "T-1", "name": "Order", "version": 1, "locales": ["en"],
              "context": { "name": {}, "profile": {}, "order": {} },
              "machine": {
                "initial": "edit",
                "states": {
                  "edit": {
                    "view": { "component": "Page@1", "props": { "title": { "key": "edit.title" } }, "children": [
                      { "component": "Field@2", "props": { "bind": "name", "label": { "key": "name.label" }, "required": true } },
                      { "component": "Action", "props": { "label": { "key": "save" }, "action": "save" } } ] },
                    "on": { "save": "review" }
                  },
                  "review": {
                    "load": ["profile.lookup"],
                    "onLoadError": "offline",
                    "view": { "component": "Page@1", "props": { "title": { "key": "review.title", "args": { "name": "profile.displayName" } } },
                      "children": [ { "component": "Action", "props": { "label": { "key": "send" }, "action": "send" } } ] },
                    "on": { "send": { "target": "done", "invoke": "orders.place", "onError": "edit" } }
                  },
                  "offline": {
                    "view": { "component": "Page@1", "props": { "title": { "key": "offline.title" } },
                      "children": [ { "component": "Action", "props": { "label": { "key": "retry" }, "action": "retry" } } ] },
                    "on": { "retry": "review" }
                  },
                  "done": { "type": "final", "outcome": "success", "view": { "component": "Page@1", "props": { "title": { "key": "done.title" } } } }
                }
              }
            }"""));
    }

    /** Loads a queue position on start, and a receipt when it times out after a second. */
    static Map<String, Object> queue() {
        return Json.obj(Json.parse("""
            {
              "id": "T-2", "name": "Queue", "version": 1, "locales": ["en"],
              "context": { "queue": {}, "receipt": {} },
              "machine": {
                "initial": "waiting",
                "anyState": { "expire": { "after": "PT1S", "target": "over" } },
                "states": {
                  "waiting": {
                    "load": "queue.position",
                    "view": { "component": "Page@1", "props": { "title": { "key": "waiting.title", "args": { "position": "queue.position" } } },
                      "children": [ { "component": "Action", "props": { "label": { "key": "cancel" }, "action": "cancel" } } ] },
                    "on": { "cancel": "over" }
                  },
                  "over": { "type": "final", "outcome": "abandoned", "load": ["receipt.fetch"],
                    "view": { "component": "Page@1", "props": { "title": { "key": "over.title" } } } }
                }
              }
            }"""));
    }

    /** A new, empty database, which close drops. */
    record Database(String url, AutoCloseable drop) implements AutoCloseable {
        @Override
        public void close() throws Exception {
            drop.close();
        }
    }

    static Database throwawayDatabase() throws SQLException {
        String root = Path.of("../..").toAbsolutePath().normalize().toString();
        String base = System.getenv().getOrDefault("DATABASE_URL",
                "postgres://atlas@localhost/postgres?host=" + URLEncoder.encode(root + "/engines/.postgres", StandardCharsets.UTF_8));
        byte[] bytes = new byte[4];
        new SecureRandom().nextBytes(bytes);
        String name = "atlas_test_" + HexFormat.of().formatHex(bytes);
        admin(base, "CREATE DATABASE " + name);
        return new Database(withDatabase(base, name), () -> admin(base, "DROP DATABASE " + name + " WITH (FORCE)"));
    }

    private static void admin(String base, String sql) throws SQLException {
        try (Connection c = Store.connect(withDatabase(base, "postgres")); Statement st = c.createStatement()) {
            st.execute(sql);
        }
    }

    private static String withDatabase(String url, String name) {
        URI uri = URI.create(url);
        return uri.getScheme() + "://" + uri.getRawAuthority() + "/" + name + (uri.getRawQuery() == null ? "" : "?" + uri.getRawQuery());
    }
}
