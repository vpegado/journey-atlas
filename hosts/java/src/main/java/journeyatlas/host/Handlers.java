package journeyatlas.host;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.util.regex.Pattern;
import journeyatlas.engine.Guard;
import journeyatlas.engine.Json;
import journeyatlas.engine.Provider;
import journeyatlas.engine.Service;
import journeyatlas.engine.ServiceException;

/**
 * This repository's guards and side effects, for J-014 and J-015. Journey files refer to them by
 * name, and validation fails on a name that is missing here. Guards are pure functions of the
 * context.
 */
final class Handlers {
    private static final Pattern EMAIL = Pattern.compile("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$");

    static final Map<String, Guard> GUARDS = Map.of(
            "clientIsValid", ctx -> Json.getPath(ctx, "client.name") instanceof String name && !name.isBlank()
                    && Json.getPath(ctx, "client.email") instanceof String email && EMAIL.matcher(email).matches(),
            "invoiceHasLines", ctx -> Json.getPath(ctx, "invoice.lines") instanceof List<?> lines && !lines.isEmpty(),
            "invoiceIsComplete", ctx -> Json.getPath(ctx, "invoice.amount") instanceof Number amount
                    && amount.doubleValue() > 0
                    && Json.getPath(ctx, "invoice.dueDate") instanceof String due && !due.isEmpty(),
            "bankidComplete", ctx -> "complete".equals(Json.getPath(ctx, "bankid.status")),
            "bankidFailed", ctx -> "failed".equals(Json.getPath(ctx, "bankid.status")));

    /** Side effects return a result to merge into the context, or throw ServiceException. */
    static final Map<String, Service> SERVICES = Map.of(
            // Stand-in for the invoicing service.
            "invoices.send", ctx -> {
                Object email = Json.getPath(ctx, "client.email");
                if (email instanceof String s && s.endsWith("@fail.example")) {
                    throw new ServiceException("invoicing service rejected the invoice");
                }
                return Map.of("invoice", Map.of("status", "sent"));
            },
            "bankid.auth", ctx -> {
                String orderRef = UUID.randomUUID().toString();
                String qrStartToken = UUID.randomUUID().toString();
                Map<String, Object> bankid = map(
                        "orderRef", orderRef, "qrStartToken", qrStartToken, "polls", 0, "status", "pending",
                        "hintCode", "outstandingTransaction", "qr", bankidQr(orderRef, qrStartToken, 0));
                return map("bankid", bankid, "identity", null);
            },
            "bankid.collect", Handlers::bankidCollect,
            "bankid.cancel", ctx -> map("bankid", map("status", "cancelled", "hintCode", null, "qr", null)));

    // The simulated BankID service. See "Guards and side effects for J-015" in engines/README.md.
    /** Context data providers for the conformance suite's J-902. See "Providers for J-902" in engines/README.md. */
    static final Map<String, Provider> PROVIDERS = Map.of(
            "conformance.count", ctx -> {
                if ("fail-start".equals(ctx.get("mode"))) throw new ServiceException("the count failed");
                int count = Json.getPath(ctx, "loaded.count") instanceof Number n ? n.intValue() : 0;
                return Map.of("loaded", Map.of("count", count + 1));
            },
            "conformance.check", ctx -> {
                if ("fail".equals(ctx.get("mode"))) throw new ServiceException("the check failed");
                return Map.of("loaded", Map.of("checked", true));
            });

    private static final String BANKID_KEY = "journey-atlas-bankid-simulator";
    // The "slow" scenario's second poll takes this long, which is longer than any timeout the tests set.
    private static final long BANKID_SLOW_MS = 60_000;
    private static final List<String> BANKID_FAILURES = List.of("userCancel", "expiredTransaction", "startFailed", "certificateErr");

    private static String hmac(String key, String text) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return HexFormat.of().formatHex(mac.doFinal(text.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    private static String bankidQr(String orderRef, String qrStartToken, int polls) {
        String time = Integer.toString(polls * 2);
        return "bankid." + qrStartToken + "." + time + "." + hmac(hmac(BANKID_KEY, orderRef), time);
    }

    private static Map<String, Object> bankidCollect(Map<String, Object> ctx) {
        String orderRef = String.valueOf(Json.getPath(ctx, "bankid.orderRef"));
        String qrStartToken = String.valueOf(Json.getPath(ctx, "bankid.qrStartToken"));
        int polls = (Json.getPath(ctx, "bankid.polls") instanceof Number n ? n.intValue() : 0) + 1;
        String scenario = Json.getPath(ctx, "bankid.scenario") instanceof String sc ? sc : "complete";
        String qr = bankidQr(orderRef, qrStartToken, polls);
        if (polls == 1) {
            return map("bankid", map("polls", polls, "status", "pending", "hintCode", "outstandingTransaction", "qr", qr));
        }
        if (scenario.equals("error")) throw new ServiceException("the BankID service did not answer");
        if (scenario.equals("slow")) {
            try {
                Thread.sleep(BANKID_SLOW_MS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new ServiceException("interrupted");
            }
        }
        if (BANKID_FAILURES.contains(scenario)) {
            return map("bankid", map("polls", polls, "status", "failed", "hintCode", scenario, "qr", null));
        }
        if (polls == 2) return map("bankid", map("polls", polls, "status", "pending", "hintCode", "userSign", "qr", qr));
        return map(
                "bankid", map("polls", polls, "status", "complete", "hintCode", null, "qr", null),
                "identity", map("personalNumber", "190001010000", "name", "Test Testsson", "givenName", "Test", "surname", "Testsson"));
    }

    /** An ordered map from alternating keys and values, which may be null, unlike Map.of. */
    private static Map<String, Object> map(Object... pairs) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) out.put((String) pairs[i], pairs[i + 1]);
        return out;
    }

    private Handlers() {}
}
