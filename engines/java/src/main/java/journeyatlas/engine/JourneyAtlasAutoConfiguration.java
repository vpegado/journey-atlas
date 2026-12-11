package journeyatlas.engine;

import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnBean;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.web.method.HandlerTypePredicate;
import org.springframework.web.servlet.config.annotation.PathMatchConfigurer;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * Serves the journey API of the application's {@link JourneyAtlas} bean, under its base path. Paths
 * outside the API are left to the rest of the application; with the property
 * {@code journey-atlas.pass-through=false}, the engine answers them 404 itself, for an application
 * that serves only the engine.
 */
@AutoConfiguration
@ConditionalOnBean(JourneyAtlas.class)
public class JourneyAtlasAutoConfiguration {
    @Bean
    JourneyController journeyController(JourneyAtlas atlas) {
        return new JourneyController(atlas);
    }

    @Bean
    WebMvcConfigurer journeyAtlasBasePath(JourneyAtlas atlas) {
        return new WebMvcConfigurer() {
            @Override
            public void configurePathMatch(PathMatchConfigurer configurer) {
                if (!atlas.basePath().isEmpty()) {
                    configurer.addPathPrefix(atlas.basePath(),
                            HandlerTypePredicate.forAssignableType(JourneyController.class, NotFoundController.class));
                }
            }
        };
    }

    @Bean
    @ConditionalOnProperty(name = "journey-atlas.pass-through", havingValue = "false")
    NotFoundController journeyAtlasNotFound(JourneyAtlas atlas) {
        return new NotFoundController(atlas.basePath());
    }
}
