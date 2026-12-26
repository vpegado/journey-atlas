package journeyatlas.host;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Base64;
import java.util.HexFormat;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import journeyatlas.engine.Caller;
import journeyatlas.engine.Json;

/**
 * Who a request comes from, when a gateway in front of the engine has checked it: the gateway signs
 * the Journey-Session header with a secret it shares with this host. See "Sessions and access" in
 * engines/README.md.
 */
final class Sessions {
    private Sessions() {}

    /** The caller a header names, or null when it is missing, expired or not signed with the secret. */
    static Caller read(String header, String secret, long nowSeconds) {
        String[] parts = (header == null ? "" : header).split("\\.", -1);
        if (parts.length != 2) return null;
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            if (!MessageDigest.isEqual(HexFormat.of().parseHex(parts[1]), mac.doFinal(parts[0].getBytes(StandardCharsets.UTF_8)))) return null;
        } catch (IllegalArgumentException e) {
            return null; // not hexadecimal
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
        Object caller = Json.parse(new String(Base64.getUrlDecoder().decode(parts[0]), StandardCharsets.UTF_8));
        if (!(Json.getPath(caller, "exp") instanceof Number exp) || exp.longValue() <= nowSeconds) return null;
        return new Caller((String) Json.getPath(caller, "session"), (String) Json.getPath(caller, "user"), (String) Json.getPath(caller, "key"));
    }
}
