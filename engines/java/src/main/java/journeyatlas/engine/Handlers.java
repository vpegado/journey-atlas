package journeyatlas.engine;

import java.util.List;
import java.util.Map;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.regex.Pattern;

/**
 * Named guards and side effects. Journey files refer to these by name, and validation fails on a
 * name that is missing here. Guards are pure functions of the context.
 */
final class Handlers {
    static final class ServiceException extends RuntimeException {
        ServiceException(String message) {
            super(message);
        }
    }

    private static final Pattern EMAIL = Pattern.compile("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$");

    static final Map<String, Predicate<Map<String, Object>>> GUARDS = Map.of(
            "clientIsValid", ctx -> Json.getPath(ctx, "client.name") instanceof String name && !name.isBlank()
                    && Json.getPath(ctx, "client.email") instanceof String email && EMAIL.matcher(email).matches(),
            "invoiceHasLines", ctx -> Json.getPath(ctx, "invoice.lines") instanceof List<?> lines && !lines.isEmpty(),
            "invoiceIsComplete", ctx -> Json.getPath(ctx, "invoice.amount") instanceof Number amount
                    && amount.doubleValue() > 0
                    && Json.getPath(ctx, "invoice.dueDate") instanceof String due && !due.isEmpty());

    /** Side effects return a result to merge into the context, or throw ServiceException. */
    static final Map<String, Function<Map<String, Object>, Map<String, Object>>> SERVICES = Map.of(
            // Stand-in for the invoicing service.
            "invoices.send", ctx -> {
                Object email = Json.getPath(ctx, "client.email");
                if (email instanceof String s && s.endsWith("@fail.example")) {
                    throw new ServiceException("invoicing service rejected the invoice");
                }
                return Map.of("invoice", Map.of("status", "sent"));
            });

    private Handlers() {}
}
