package journeyatlas.host;

import jakarta.servlet.http.HttpServletRequest;
import java.sql.SQLException;
import java.util.Map;
import java.util.UUID;
import journeyatlas.engine.Caller;
import journeyatlas.engine.JourneyAtlas;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RestController;

/** Starts anonymous sessions and signs out, when this host issues session tokens. */
@RestController
@ConditionalOnProperty(name = "journey-atlas.sessions", havingValue = "tokens")
class TokenController {
    private final Tokens tokens;
    private final JourneyAtlas atlas;

    TokenController(Tokens tokens, JourneyAtlas atlas) {
        this.tokens = tokens;
        this.atlas = atlas;
    }

    @PostMapping("/sessions")
    ResponseEntity<Map<String, String>> start() {
        return ResponseEntity.status(201).cacheControl(CacheControl.noStore()).contentType(MediaType.APPLICATION_JSON)
                .body(Map.of("token", tokens.issue(UUID.randomUUID().toString(), null)));
    }

    @DeleteMapping("/sessions/current")
    ResponseEntity<Void> signOut(HttpServletRequest req) throws SQLException {
        Caller caller = tokens.identify(req);
        if (caller != null) atlas.signOut(caller.session());
        return ResponseEntity.noContent().build();
    }
}
