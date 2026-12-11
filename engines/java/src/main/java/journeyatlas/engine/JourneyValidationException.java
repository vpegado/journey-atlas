package journeyatlas.engine;

import java.util.List;

/** Thrown when the journeys a host gives the engine do not validate. */
public class JourneyValidationException extends RuntimeException {
    private final List<String> errors;

    public JourneyValidationException(List<String> errors) {
        super("Journey validation failed:\n  " + String.join("\n  ", errors));
        this.errors = List.copyOf(errors);
    }

    /** Every validation error. */
    public List<String> errors() {
        return errors;
    }
}
