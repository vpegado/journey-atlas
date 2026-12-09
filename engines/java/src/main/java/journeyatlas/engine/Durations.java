package journeyatlas.engine;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * ISO 8601 durations made of weeks, days, hours, minutes and seconds. Months and years are refused
 * because their length depends on the calendar.
 */
final class Durations {
    private static final Pattern DURATION =
            Pattern.compile("^P(?:(\\d+)W)?(?:(\\d+)D)?(?:T(?:(\\d+)H)?(?:(\\d+)M)?(?:(\\d+(?:\\.\\d+)?)S)?)?$");

    private Durations() {}

    /** Milliseconds, or null when the text is not a supported duration. */
    static Long parse(Object text) {
        if (!(text instanceof String s) || s.equals("P") || s.endsWith("T")) return null;
        Matcher m = DURATION.matcher(s);
        if (!m.matches()) return null;
        double[] p = new double[5];
        for (int i = 0; i < 5; i++) p[i] = m.group(i + 1) == null ? 0 : Double.parseDouble(m.group(i + 1));
        return Math.round(((((p[0] * 7 + p[1]) * 24 + p[2]) * 60 + p[3]) * 60 + p[4]) * 1000);
    }
}
