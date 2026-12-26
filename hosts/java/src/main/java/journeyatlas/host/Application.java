package journeyatlas.host;

import java.util.List;
import java.util.Map;
import journeyatlas.engine.JourneyAtlas;
import journeyatlas.engine.JourneyFiles;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;

/**
 * This repository's Java host: the engine library with the journeys, design system, copy and
 * handlers in this repository. Validates every journey before Spring starts, so invalid journeys
 * stop it and {@code --validate} works without a server.
 */
@SpringBootApplication
public class Application {
    private static final Config CONFIG = Config.load(System.getenv());

    /** Everything the engine checks journeys against, from this repository's files. */
    static JourneyAtlas.Builder definitions(Config config) {
        return JourneyAtlas.builder()
                .journeys(JourneyFiles.readJourneyDirs(config.journeyDirs()))
                .candidates(JourneyFiles.readJourneyDirs(config.candidateDirs()))
                .components(JourneyFiles.readJsonDir(config.schemaDir()))
                .copy(JourneyFiles.readCopyFiles(config.copyFiles()))
                .guards(Handlers.GUARDS)
                .services(Handlers.SERVICES)
                .providers(Handlers.PROVIDERS)
                .defaultLocale(config.defaultLocale());
    }

    @Bean
    @ConditionalOnProperty(name = "journey-atlas.sessions", havingValue = "tokens")
    Tokens tokens() throws Exception {
        return new Tokens(CONFIG.databaseUrl(), CONFIG.sessionTtlMs());
    }

    @Bean
    JourneyAtlas journeyAtlas(ObjectProvider<Tokens> issued) throws Exception {
        JourneyAtlas.Builder builder = definitions(CONFIG);
        if (CONFIG.inspector()) {
            // The files as read, for the journey editor, which edits them, with paths from the repository root.
            builder.journeySources(JourneyFiles.readJourneySources(CONFIG.journeyDirs(), Config.root()))
                    .copySources(JourneyFiles.readSources(CONFIG.copyFiles(), Config.root()))
                    .supportedApps(java.nio.file.Files.exists(CONFIG.supportedApps()) ? ReleaseOrder.readSupported(CONFIG.supportedApps()) : null);
        }
        // Who may reach an instance; see "Sessions and access" in engines/README.md. The dashboard is
        // for whoever may see how journeys work inside.
        Tokens tokens = issued.getIfAvailable();
        if (tokens != null) {
            builder.identify(tokens::identify)
                    .healthAccess(req -> CONFIG.inspector())
                    .onSignIn((req, session) -> Map.of("Journey-Token", tokens.issue(session.id(), session.signedInAt())));
        } else if (CONFIG.sessions().equals("gateway")) {
            builder.identify(req -> Sessions.read(req.getHeader("Journey-Session"), CONFIG.sessionSecret(), System.currentTimeMillis() / 1000))
                    .healthAccess(req -> CONFIG.inspector());
        } else {
            builder.open();
        }
        JourneyAtlas atlas = builder
                .databaseUrl(CONFIG.databaseUrl())
                .analytics(JourneyFiles.ndjsonSink(CONFIG.analyticsLog()))
                .coverage(() -> JourneyFiles.readNdjson(CONFIG.coverageFiles()))
                .invokeTimeout(java.time.Duration.ofMillis(CONFIG.invokeTimeoutMs()))
                .fallbackPauseMax(java.time.Duration.ofMillis(CONFIG.fallbackPauseMaxMs()))
                .retentionPoll(java.time.Duration.ofMillis(CONFIG.retentionPollMs()))
                .sessionKeep(CONFIG.sessionKeepMs() > 0 ? java.time.Duration.ofMillis(CONFIG.sessionKeepMs()) : null)
                .timerPoll(java.time.Duration.ofMillis(CONFIG.timerPollMs()))
                .inspector(CONFIG.inspector())
                .build();
        Handlers.engine = atlas;
        return atlas;
    }

    public static void main(String[] args) {
        JourneyAtlas.Builder defs = definitions(CONFIG);
        List<String> errors = defs.validate();
        if (!errors.isEmpty()) {
            System.err.println("Journey validation failed:\n  " + String.join("\n  ", errors));
            System.exit(1);
        }
        if (List.of(args).contains("--validate")) {
            List<String> late = ReleaseOrder.check(defs, ReleaseOrder.readSupported(CONFIG.supportedApps()));
            if (!late.isEmpty()) {
                System.err.println("Release order failed:\n  " + String.join("\n  ", late));
                System.exit(1);
            }
            List<String> ids = defs.journeyIds();
            System.out.println(ids.size() + " journeys valid: " + String.join(", ", ids));
            return;
        }

        SpringApplication app = new SpringApplication(Application.class);
        app.setDefaultProperties(Map.of(
                "server.port", CONFIG.port(),
                "spring.main.banner-mode", "off",
                "logging.level.root", "WARN",
                "journey-atlas.sessions", CONFIG.sessions(),
                // This application serves only the engine, so the engine answers every path.
                "journey-atlas.pass-through", "false"));
        var context = app.run(args);
        System.out.println("journey-atlas java engine on :" + CONFIG.port() + " with "
                + String.join(", ", context.getBean(JourneyAtlas.class).journeyIds()));
    }
}
