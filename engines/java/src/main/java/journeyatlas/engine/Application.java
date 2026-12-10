package journeyatlas.engine;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.support.GenericApplicationContext;

/**
 * Loads and validates every journey before Spring starts, so invalid journeys stop the engine and
 * {@code --validate} works without a server. Then starts the API and the timer sweeper.
 */
@SpringBootApplication
public class Application {
    public static void main(String[] args) throws Exception {
        Config config = Config.load(System.getenv());
        Schemas schemas = new Schemas(config.schemaDir());
        Copy copy = new Copy(config.copyFiles(), config.defaultLocale());
        JourneyCompiler compiler = new JourneyCompiler(schemas, copy);

        List<String> errors = new java.util.ArrayList<>(copy.errors);
        Map<String, Journey> journeys = new LinkedHashMap<>();
        for (var dir : config.journeyDirs()) {
            try (var files = java.nio.file.Files.list(dir)) {
                for (var file : files.filter(f -> f.toString().endsWith(".json")).sorted().toList()) {
                    JourneyCompiler.Result r = compiler.compile(Json.parse(java.nio.file.Files.readString(file)));
                    r.errors().forEach(e -> errors.add(file + ": " + e));
                    if (r.journey() != null) {
                        if (journeys.containsKey(r.journey().id())) errors.add(file + ": journey " + r.journey().id() + " is defined twice");
                        journeys.put(r.journey().id(), r.journey());
                    }
                }
            }
        }
        if (!errors.isEmpty()) {
            System.err.println("Journey validation failed:\n  " + String.join("\n  ", errors));
            System.exit(1);
        }
        if (List.of(args).contains("--validate")) {
            System.out.println(journeys.size() + " journeys valid: " + String.join(", ", journeys.keySet()));
            return;
        }

        Store store = new Store(config.databaseUrl());
        for (Journey j : journeys.values()) {
            if (store.saveDefinition(j.id(), j.version(), Json.write(j.raw()))) {
                System.err.println(j.id() + " v" + j.version() + " changed without a version bump; running instances now use the new file");
            }
        }
        Engine engine = new Engine(journeys, store, schemas, copy, config);
        Changes changes = new Changes(store);

        SpringApplication app = new SpringApplication(Application.class);
        app.setDefaultProperties(Map.of(
                "server.port", config.port(),
                "spring.main.banner-mode", "off",
                "logging.level.root", "WARN"));
        app.addInitializers(ctx -> {
            ((GenericApplicationContext) ctx).registerBean(Engine.class, () -> engine);
            ((GenericApplicationContext) ctx).registerBean(Changes.class, () -> changes);
        });
        app.run(args);

        ScheduledExecutorService sweeper = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "timer-sweeper");
            t.setDaemon(true);
            return t;
        });
        sweeper.scheduleWithFixedDelay(() -> {
            try {
                engine.sweep();
            } catch (Exception e) {
                System.err.println("timer sweep failed: " + e);
            }
        }, config.timerPollMs(), config.timerPollMs(), TimeUnit.MILLISECONDS);
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            sweeper.shutdown();
            changes.close();
            try {
                store.close();
            } catch (Exception ignored) {
                // closing on exit
            }
        }));
        System.out.println("journey-atlas java engine on :" + config.port() + " with " + String.join(", ", journeys.keySet()));
    }
}
