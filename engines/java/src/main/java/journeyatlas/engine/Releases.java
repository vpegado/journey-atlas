package journeyatlas.engine;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/**
 * Gradual release: which version of a journey a new instance starts on, while a candidate is loaded
 * beside the current one. Every engine chooses alike; see "Gradual release" in engines/README.md.
 */
final class Releases {
    /** Shares are stored in hundredths of a percent, so they compare as whole numbers. */
    private static final int WHOLE = 10_000;

    private Releases() {}

    /** A share in percent as it is stored. Throws when it is not from 0 to 100 with at most two decimals. */
    static int storedShare(double percent) {
        long share = Math.round(percent * 100);
        if (!(percent >= 0 && percent <= 100) || Math.abs(percent * 100 - share) > 1e-6) {
            throw new IllegalArgumentException("a share is a percentage from 0 to 100, with at most two decimals");
        }
        return (int) share;
    }

    /**
     * Whether a key is among the share of keys that start on a journey's candidate. A key keeps its place
     * while the share changes, so raising it only adds keys; another candidate places them anew.
     */
    static boolean takesCandidate(String journey, int version, String key, int share) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest((journey + "@" + version + ":" + key).getBytes(StandardCharsets.UTF_8));
            return Integer.toUnsignedLong(ByteBuffer.wrap(hash).getInt()) % WHOLE < share;
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
