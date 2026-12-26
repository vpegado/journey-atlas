package journeyatlas.host;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.util.regex.Pattern;
import journeyatlas.engine.ActingSession;
import journeyatlas.engine.Erasure;
import journeyatlas.engine.Guard;
import journeyatlas.engine.JourneyAtlas;
import journeyatlas.engine.Json;
import journeyatlas.engine.Provider;
import journeyatlas.engine.Release;
import journeyatlas.engine.Service;
import journeyatlas.engine.ServiceException;
import journeyatlas.engine.SessionGuard;
import journeyatlas.engine.SessionService;

/**
 * This repository's guards and side effects, for J-014 to J-018. Journey files refer to them by
 * name, and validation fails on a name that is missing here. Guards only read the
 * context, and the session.
 */
final class Handlers {
    private static final Pattern EMAIL = Pattern.compile("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$");
    // Above this many kronor a month, the simulated screening asks for a person to look.
    private static final double KYC_REVIEW_MONTHLY = 250_000;
    private static final SecureRandom RANDOM = new SecureRandom();
    // J-018's folders.
    private static final List<String> MAIL_FOLDERS = List.of("inbox", "sent", "archive", "trash");

    private static boolean filled(Map<String, Object> ctx, String path) {
        return Json.getPath(ctx, path) instanceof String s && !s.isBlank();
    }

    static final Map<String, Guard> GUARDS = Map.ofEntries(
            // The conformance suite's J-910 and J-911. See "Guards and side effects for J-910" in engines/README.md.
            Map.entry("signedInRecently", (SessionGuard) (ctx, session) -> session != null && session.signedInAt() != null
                    && Duration.between(session.signedInAt(), Instant.now()).toMillis() < 3000),
            Map.entry("signedInStrongly", (SessionGuard) (ctx, session) -> session != null && "strong".equals(session.level())),
            Map.entry("clientIsValid", ctx -> Json.getPath(ctx, "client.name") instanceof String name && !name.isBlank()
                    && Json.getPath(ctx, "client.email") instanceof String email && EMAIL.matcher(email).matches()),
            Map.entry("invoiceHasLines", ctx -> Json.getPath(ctx, "invoice.lines") instanceof List<?> lines && !lines.isEmpty()),
            Map.entry("invoiceIsComplete", ctx -> Json.getPath(ctx, "invoice.amount") instanceof Number amount
                    && amount.doubleValue() > 0
                    && Json.getPath(ctx, "invoice.dueDate") instanceof String due && !due.isEmpty()),
            Map.entry("bankidComplete", ctx -> "complete".equals(Json.getPath(ctx, "bankid.status"))),
            Map.entry("bankidFailed", ctx -> "failed".equals(Json.getPath(ctx, "bankid.status"))),
            Map.entry("customerIsComplete", ctx -> List.of("occupation", "address", "postalCode", "city", "taxCountry").stream()
                    .allMatch(k -> filled(ctx, "customer." + k))),
            Map.entry("usageIsComplete", ctx -> filled(ctx, "customer.purpose") && filled(ctx, "customer.sourceOfFunds")
                    && Json.getPath(ctx, "customer.monthlyIncoming") instanceof Number n && n.doubleValue() >= 0),
            Map.entry("pepRoleGiven", ctx -> filled(ctx, "customer.pepRole")),
            Map.entry("screeningCleared", ctx -> "cleared".equals(Json.getPath(ctx, "screening.status"))),
            Map.entry("screeningNeedsReview", ctx -> "review".equals(Json.getPath(ctx, "screening.status"))),
            Map.entry("explanationIsComplete", ctx -> filled(ctx, "explanation.origin") && filled(ctx, "explanation.details")),
            Map.entry("draftIsComplete", ctx -> filled(ctx, "mail.draft.to") && filled(ctx, "mail.draft.subject")),
            Map.entry("folderIsSent", ctx -> "sent".equals(Json.getPath(ctx, "mail.folder"))),
            Map.entry("folderIsArchive", ctx -> "archive".equals(Json.getPath(ctx, "mail.folder"))),
            Map.entry("folderIsTrash", ctx -> "trash".equals(Json.getPath(ctx, "mail.folder"))));

    /** Side effects return a result to merge into the context, or throw ServiceException. */
    private static final Map<String, Service> OTHER_SERVICES = Map.of(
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
            "bankid.collect", (SessionService) Handlers::bankidCollect,
            "bankid.cancel", ctx -> map("bankid", map("status", "cancelled", "hintCode", null, "qr", null)),
            // The simulated screening and case services, for J-016 and J-017. See "Guards and side
            // effects for J-016 and J-017" in engines/README.md.
            "kyc.screen", ctx -> {
                Object scenario = Json.getPath(ctx, "screening.scenario");
                if ("error".equals(scenario)) throw new ServiceException("the screening service did not answer");
                if ("match".equals(scenario)) return map("screening", map("status", "match"));
                double monthly = Json.getPath(ctx, "customer.monthlyIncoming") instanceof Number n ? n.doubleValue() : 0;
                boolean review = filled(ctx, "customer.pepRole") || monthly > KYC_REVIEW_MONTHLY;
                return map("screening", map("status", review ? "review" : "cleared"));
            },
            "aml.submit", ctx -> {
                if ("error".equals(Json.getPath(ctx, "amlCase.scenario"))) throw new ServiceException("the case service did not answer");
                byte[] bytes = new byte[4];
                RANDOM.nextBytes(bytes);
                return map("amlCase", map("status", "submitted", "caseId", "AML-" + HexFormat.of().withUpperCase().formatHex(bytes)));
            },
            "aml.report", ctx -> map("amlCase", map("status", "reported")));

    // The simulated mail service, for J-018. See "Guards and side effects for J-018" in engines/README.md.
    private static final Map<String, Service> MAIL_SERVICES = Map.of(
            "mail.archive", ctx -> {
                mailAvailable(ctx);
                List<Map<String, Object>> messages = mailbox(ctx);
                opened(ctx, messages).put("folder", "archive");
                return map("mail", map("messages", messages));
            },
            // Moves a message to the trash, or deletes it for good when it is there already.
            "mail.delete", ctx -> {
                mailAvailable(ctx);
                List<Map<String, Object>> messages = mailbox(ctx);
                Map<String, Object> message = opened(ctx, messages);
                if ("trash".equals(message.get("folder"))) messages.remove(message);
                else message.put("folder", "trash");
                return map("mail", map("messages", messages));
            },
            // Files the draft in Sent, from whoever is identified, and shows that folder.
            "mail.send", ctx -> {
                mailAvailable(ctx);
                List<Map<String, Object>> messages = mailbox(ctx);
                int next = messages.stream().mapToInt(m -> mailNumber(m.get("id"))).max().orElse(0) + 1;
                messages.add(map("id", "m-" + next, "folder", "sent",
                        "from", filled(ctx, "identity.name") ? text(ctx, "identity.name") : "Kim Berg",
                        "to", text(ctx, "mail.draft.to"), "subject", text(ctx, "mail.draft.subject"),
                        "date", java.time.LocalDate.now(java.time.ZoneOffset.UTC).toString(), "unread", false,
                        "body", text(ctx, "mail.draft.body")));
                return map("mail", map("messages", messages, "folder", "sent", "draft", null));
            },
            "mail.discard", ctx -> map("mail", map("draft", null)));

    /** Set once the engine has started, which is after its handlers are made, for conformance.erase and conformance.release. */
    static volatile JourneyAtlas engine;

    /** The conformance suite's J-910: signs in whoever the form names, which only a test may do. */
    private static final Map<String, Service> CONFORMANCE_SERVICES = Map.of(
            // J-921: changes the share of the journey its context names, which only a test may do.
            "conformance.release", ctx -> {
                Release r = engine.release((String) ctx.get("journey"), ((Number) ctx.get("share")).doubleValue(), (String) ctx.get("by"), (String) ctx.get("reason"));
                return map("result", map("journey", r.journey(), "current", r.current(), "candidate", r.candidate(), "share", r.share(), "changes",
                        r.changes().stream().map(c -> map("share", c.share(), "by", c.by(), "reason", c.reason())).toList()));
            },
            // J-916: erases whoever its context names, which only a test may do.
            "conformance.erase", ctx -> {
                Erasure done = ctx.get("user") instanceof String user ? engine.eraseUser(user) : engine.eraseInstance((String) ctx.get("instance"));
                return map("result", map("erased", done.erased(), "postponed", done.postponed().stream()
                        .map(p -> map("journey", p.journey(), "instance", p.instance(), "until", p.until(), "reason", p.reason())).toList()));
            },
            "conformance.signIn", (SessionService) (ctx, session) -> {
                if (session == null) throw new ServiceException("sessions are off");
                session.signIn((String) ctx.get("who"), (String) ctx.get("level"));
                if ("slow".equals(ctx.get("level"))) Thread.sleep(100);
                if ("too-slow".equals(ctx.get("level"))) Thread.sleep(1000);
                return Map.of("signedIn", true);
            },
            "conformance.signOut", (SessionService) (ctx, session) -> {
                if (session != null) session.signOut();
                return null;
            });

    static final Map<String, Service> SERVICES = merged(merged(OTHER_SERVICES, MAIL_SERVICES), CONFORMANCE_SERVICES);

    private static Map<String, Service> merged(Map<String, Service> a, Map<String, Service> b) {
        Map<String, Service> out = new LinkedHashMap<>(a);
        out.putAll(b);
        return Map.copyOf(out);
    }

    private static int mailNumber(Object id) {
        try {
            return id instanceof String s && s.startsWith("m-") ? Integer.parseInt(s.substring(2)) : 0;
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    private static String text(Map<String, Object> ctx, String path) {
        return Json.getPath(ctx, path) instanceof String s ? s.trim() : "";
    }

    // The simulated BankID service. See "Guards and side effects for J-015" in engines/README.md.
    /**
     * Context data providers: J-018's mailbox, and the conformance suite's J-902. See "Guards and side
     * effects for J-018" and "Providers for J-902" in engines/README.md.
     */
    static final Map<String, Provider> PROVIDERS = Map.of(
            "mail.mailbox", ctx -> {
                List<Map<String, Object>> messages = mailbox(ctx);
                Object chosen = Json.getPath(ctx, "mail.folder");
                String folder = chosen instanceof String f && MAIL_FOLDERS.contains(f) ? f : "inbox";
                String signedIn = filled(ctx, "identity.name") ? "yes" : "no";
                return map("mail", map("messages", messages, "folder", folder, "list", listing(messages, folder), "unread", unreadByFolder(messages),
                        "signedIn", signedIn));
            },
            // Opens the message mail.open names, and marks it read.
            "mail.message", ctx -> {
                List<Map<String, Object>> messages = mailbox(ctx);
                Map<String, Object> message = opened(ctx, messages);
                message.put("unread", false);
                Map<String, Object> shown = new LinkedHashMap<>(message);
                shown.remove("unread");
                return map("mail", map("messages", messages, "message", shown, "unread", unreadByFolder(messages)));
            },
            "conformance.count", ctx -> {
                if ("fail-start".equals(ctx.get("mode"))) throw new ServiceException("the count failed");
                int count = Json.getPath(ctx, "loaded.count") instanceof Number n ? n.intValue() : 0;
                return Map.of("loaded", Map.of("count", count + 1));
            },
            "conformance.check", ctx -> {
                if ("fail".equals(ctx.get("mode"))) throw new ServiceException("the check failed");
                return Map.of("loaded", Map.of("checked", true));
            });

    // The simulated mail service, for J-018. See "Guards and side effects for J-018" in engines/README.md.
    // The mailbox lives in the instance's context, starting from this sample.
    private static List<Map<String, Object>> sampleMailbox() {
        return new ArrayList<>(List.of(
            map("id", "m-1", "folder", "inbox", "from", "Ada Lind", "to", "Kim Berg", "subject", "Lunch on Friday?", "date", "2026-12-14", "unread", true, "body", "Hi Kim,\n\nAre you free for lunch on Friday? The new place on the square has a vegetarian special.\n\nAda"),
            map("id", "m-2", "folder", "inbox", "from", "Northbank", "to", "Kim Berg", "subject", "Your December statement is ready", "date", "2026-12-12", "unread", true, "body", "Your statement for December is ready to read in the app.\n\nThis message was sent automatically."),
            map("id", "m-3", "folder", "inbox", "from", "Bo Ek", "to", "Kim Berg", "subject", "Invoice 2026-118 is paid", "date", "2026-12-10", "unread", false, "body", "Thanks, the payment arrived today.\n\nBest regards,\nBo"),
            map("id", "m-4", "folder", "inbox", "from", "Journey Atlas", "to", "Kim Berg", "subject", "Welcome to your mailbox", "date", "2026-12-01", "unread", false, "body", "Folders are beside your messages. Open a message to read it, then archive or delete it.\n\nThis is a sample mailbox: nothing in it is sent anywhere."),
            map("id", "m-5", "folder", "sent", "from", "Kim Berg", "to", "Ada Lind", "subject", "Project kick-off", "date", "2026-12-09", "unread", false, "body", "Hi Ada,\n\nThe kick-off is on Monday at 10. I have booked the big room.\n\nKim"),
            map("id", "m-6", "folder", "sent", "from", "Kim Berg", "to", "Bo Ek", "subject", "Quote for the website", "date", "2026-12-03", "unread", false, "body", "Hi Bo,\n\nHere is the quote we talked about. It is valid until the end of the month.\n\nKim"),
            map("id", "m-7", "folder", "archive", "from", "City Theatre", "to", "Kim Berg", "subject", "Your tickets for Saturday", "date", "2026-11-20", "unread", false, "body", "Thank you for your order. Your two tickets are attached.\n\nDoors open at 18:30."),
            map("id", "m-8", "folder", "archive", "from", "Parcel Service", "to", "Kim Berg", "subject", "Your parcel has been delivered", "date", "2026-11-15", "unread", false, "body", "Your parcel was delivered to your mailbox at 14:12."),
            map("id", "m-9", "folder", "trash", "from", "Prize Desk", "to", "Kim Berg", "subject", "You have won a cruise!", "date", "2026-11-02", "unread", true, "body", "Click here to claim your prize.\n\nThis offer ends today.")));
    }

    // A copy of the mailbox to change: the context's, or the sample.
    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> mailbox(Map<String, Object> ctx) {
        if (!(Json.getPath(ctx, "mail.messages") instanceof List<?> messages)) return sampleMailbox();
        List<Map<String, Object>> copy = new ArrayList<>();
        for (Object m : messages) copy.add(new LinkedHashMap<>((Map<String, Object>) m));
        return copy;
    }

    // The message mail.open names, or a failure when there is none.
    private static Map<String, Object> opened(Map<String, Object> ctx, List<Map<String, Object>> messages) {
        Object id = Json.getPath(ctx, "mail.open");
        return messages.stream().filter(m -> m.get("id").equals(id)).findFirst()
                .orElseThrow(() -> new ServiceException("there is no message \"" + id + "\""));
    }

    private static void mailAvailable(Map<String, Object> ctx) {
        if ("error".equals(Json.getPath(ctx, "mail.scenario"))) throw new ServiceException("the mail service did not answer");
    }

    // A folder's messages as the list shows them: newest first, then by id.
    private static List<Map<String, Object>> listing(List<Map<String, Object>> messages, String folder) {
        Comparator<Map<String, Object>> newest = Comparator.comparing((Map<String, Object> m) -> (String) m.get("date")).reversed();
        return messages.stream()
                .filter(m -> folder.equals(m.get("folder")))
                .sorted(newest.thenComparing(m -> (String) m.get("id")))
                .map(m -> map("id", m.get("id"), "title", "sent".equals(folder) ? m.get("to") : m.get("from"), "subtitle", m.get("subject"),
                        "text", String.join(" ", ((String) m.get("body")).trim().split("\\s+")), "date", m.get("date"), "unread", m.get("unread")))
                .toList();
    }

    private static Map<String, Object> unreadByFolder(List<Map<String, Object>> messages) {
        Map<String, Object> counts = new LinkedHashMap<>();
        for (String f : MAIL_FOLDERS) {
            counts.put(f, messages.stream().filter(m -> f.equals(m.get("folder")) && Boolean.TRUE.equals(m.get("unread"))).count());
        }
        return counts;
    }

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

    /** Who approves an order, and the id their session signs in with: a real service would look up the customer. */
    private record BankidPerson(String user, Map<String, Object> identity) {}

    private static final BankidPerson BANKID_PERSON = new BankidPerson("test-testsson",
            map("personalNumber", "190001010000", "name", "Test Testsson", "givenName", "Test", "surname", "Testsson"));
    private static final BankidPerson BANKID_OTHER = new BankidPerson("prov-provsson",
            map("personalNumber", "190001020000", "name", "Prov Provsson", "givenName", "Prov", "surname", "Provsson"));

    private static Map<String, Object> bankidCollect(Map<String, Object> ctx, ActingSession session) {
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
        BankidPerson person = scenario.equals("otherPerson") ? BANKID_OTHER : BANKID_PERSON;
        if (session != null) {
            // A session keeps its user, so say so rather than fail without a reason.
            String user = session.current().user();
            if (user != null && !user.equals(person.user())) {
                return map("bankid", map("polls", polls, "status", "failed", "hintCode", "otherUser", "qr", null));
            }
            session.signIn(person.user(), "bankid");
        }
        return map("bankid", map("polls", polls, "status", "complete", "hintCode", null, "qr", null), "identity", new LinkedHashMap<>(person.identity()));
    }

    /** An ordered map from alternating keys and values, which may be null, unlike Map.of. */
    private static Map<String, Object> map(Object... pairs) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) out.put((String) pairs[i], pairs[i + 1]);
        return out;
    }

    private Handlers() {}
}
