package journeyatlas.engine;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Answers every path no other controller takes, as the engine does, for an application that serves
 * only the engine. Registered by {@link JourneyAtlasAutoConfiguration} with
 * {@code journey-atlas.pass-through=false}.
 */
@RestController
class NotFoundController {
    private final String base;

    NotFoundController(String base) {
        this.base = base;
    }

    @RequestMapping("/**")
    void notFound(HttpServletRequest req) {
        JourneyController.notFound(req, base, false);
    }

    @ExceptionHandler(Problem.class)
    void onProblem(Problem p, HttpServletResponse res) throws IOException {
        JourneyController.sendProblem(res, p);
    }
}
