package journeyatlas.engine;

/** A convenient exception for a side effect or provider to fail with; any exception fails it. */
public class ServiceException extends RuntimeException {
    public ServiceException(String message) {
        super(message);
    }

    public ServiceException(String message, Throwable cause) {
        super(message, cause);
    }
}
