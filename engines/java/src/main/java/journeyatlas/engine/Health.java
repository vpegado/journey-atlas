package journeyatlas.engine;

import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.stream.Collectors;

/**
 * The health dashboard: rates each journey against its health thresholds. See "Health dashboard"
 * in engines/README.md, which every engine follows to the number.
 */
final class Health {
    static final List<String> DIMENSIONS = List.of("effectiveness", "efficiency", "satisfaction", "coverage", "inclusion");
    private static final List<String> RATINGS = List.of("green", "amber", "red");

    record Metric(String dimension, String better) {}

    static final Map<String, Metric> METRICS = Map.of(
            "success_rate", new Metric("effectiveness", "higher"),
            "median_minutes_to_final", new Metric("efficiency", "lower"),
            "task_csat", new Metric("satisfaction", "higher"),
            "transitions_tested", new Metric("coverage", "higher"),
            "max_completion_gap_between_groups", new Metric("inclusion", "lower"));

    record Threshold(String metric, Number green, Number amber) {}

    record Edge(String from, String event, String to) {}

    /** One instance; fallbacks and fallbackMs say how often one of its steps was a fallback, and for how long in ms. Version 0 is unknown. */
    record Row(String journey, int version, boolean fin, String outcome, String createdAt, String updatedAt, String channel, int fallbacks,
            long fallbackMs) {
        /** Ended without success after a fallback: left behind by the app, not the journey. */
        boolean stranded() {
            return fallbacks > 0 && fin && !"success".equals(outcome);
        }
    }

    record Covered(String journey, int version, Edge edge) {}

    private static final DateTimeFormatter ISO =
            DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC);

    private Health() {}

    /** Validates a journey's health block; null when it has none. */
    static Map<String, Threshold> check(Object health, Consumer<String> err) {
        if (health == null) return null;
        if (!(health instanceof Map<?, ?> h)) {
            err.accept("health: must be an object");
            return null;
        }
        Map<String, Threshold> out = new LinkedHashMap<>();
        Json.obj(h).forEach((dimension, t) -> {
            String at = "health." + dimension;
            if (!DIMENSIONS.contains(dimension)) {
                err.accept(at + ": not a health dimension; use " + String.join(", ", DIMENSIONS));
                return;
            }
            Object metricName = t instanceof Map<?, ?> m ? m.get("metric") : null;
            Metric metric = metricName instanceof String name ? METRICS.get(name) : null;
            if (metric == null) {
                err.accept(at + ".metric: \"" + metricName + "\" is not in the metric catalogue");
                return;
            }
            if (!metric.dimension().equals(dimension)) {
                err.accept(at + ".metric: " + metricName + " measures " + metric.dimension() + ", not " + dimension);
                return;
            }
            Map<String, Object> tm = Json.obj(t);
            if (!(tm.get("green") instanceof Number green) || !(tm.get("amber") instanceof Number amber)) {
                err.accept(at + ": green and amber must be numbers");
                return;
            }
            boolean higher = metric.better().equals("higher");
            if (higher ? green.doubleValue() < amber.doubleValue() : green.doubleValue() > amber.doubleValue()) {
                err.accept(at + ": " + metric.better() + " is better for " + metricName + ", so green must be "
                        + (higher ? "at least" : "at most") + " amber");
                return;
            }
            out.put(dimension, new Threshold((String) metricName, green, amber));
        });
        for (String d : DIMENSIONS) if (!h.containsKey(d)) err.accept("health: no threshold for " + d);
        return out;
    }

    private static final Comparator<Edge> EDGE_ORDER = Comparator
            .comparing((Edge e) -> e.from() == null ? "" : e.from())
            .thenComparing(Edge::event)
            .thenComparing(Edge::to);

    /** Every transition the journey can make, as analytics records it, sorted. */
    static List<Edge> transitions(Journey journey) {
        Set<Edge> edges = new LinkedHashSet<>();
        add(journey, edges, null, "start", journey.initial());
        for (Journey.State s : journey.states().values()) {
            if (s.fin() || s.always() != null) continue;
            s.on().forEach((event, t) -> {
                add(journey, edges, s.name(), event, t.target());
                add(journey, edges, s.name(), event, t.onError());
            });
            if (s.call() != null) s.call().on().forEach((outcome, t) -> add(journey, edges, s.name(), "return:" + outcome, t.target()));
            journey.anyEvents().forEach((event, t) -> {
                if (s.on().containsKey(event) || s.call() != null) return;
                add(journey, edges, s.name(), event, t.target());
                add(journey, edges, s.name(), event, t.onError());
            });
            for (Journey.Timer t : journey.timers()) {
                if (!s.on().containsKey(t.event())) add(journey, edges, s.name(), t.event(), t.target());
            }
        }
        return edges.stream().sorted(EDGE_ORDER).toList();
    }

    private static void add(Journey journey, Set<Edge> edges, String from, String event, String target) {
        if (target == null) return;
        for (String to : restsIn(journey, target, new HashSet<>())) edges.add(new Edge(from, event, to));
    }

    private static List<String> restsIn(Journey journey, String name, Set<String> seen) {
        Journey.State s = journey.states().get(name);
        if (s == null) return List.of(name);
        // A state whose providers fail sends the instance on to its onLoadError state instead, and one
        // whose journey cannot start, to its call's onError.
        if (s.call() != null) return List.of(name, s.call().onError());
        if (s.always() == null) return s.onLoadError() == null ? List.of(name) : List.of(name, s.onLoadError());
        if (!seen.add(name)) return List.of();
        List<String> out = new ArrayList<>();
        for (Journey.Transition t : s.always()) out.addAll(restsIn(journey, t.target(), seen));
        return out;
    }

    /** The transitions in analytics events from test runs. Anything that is not an analytics event is skipped. */
    static List<Covered> coverageOf(Iterable<?> events) {
        List<Covered> out = new ArrayList<>();
        for (Object event : events) {
            if (event instanceof Map<?, ?> m && m.get("journey") instanceof String j && m.get("journeyVersion") instanceof Integer v
                    && m.get("event") instanceof String e && m.get("to") instanceof String to
                    && (m.get("from") == null || m.get("from") instanceof String)) {
                out.add(new Covered(j, v, new Edge((String) m.get("from"), e, to)));
            }
        }
        return out;
    }

    /**
     * The report, as the JSON the contract describes. The candidates, by journey, are shown beside their
     * journeys' current versions, with the shares they have had.
     */
    static Map<String, Object> report(List<Journey> journeys, List<Row> rows, List<Covered> coverage, long now, Number days, int minSample,
            Map<String, Journey> candidates, List<Release> releases) {
        long since = now - Math.round(days.doubleValue() * 86_400_000);
        List<Row> inPeriod = rows.stream().filter(r -> {
            long at = Instant.parse(r.createdAt()).toEpochMilli();
            return at >= since && at <= now;
        }).toList();
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("since", ISO.format(Instant.ofEpochMilli(since)));
        out.put("until", ISO.format(Instant.ofEpochMilli(now)));
        out.put("days", days);
        out.put("minSample", minSample);
        out.put("coverageEvents", coverage.size());
        out.put("journeys", journeys.stream()
                .sorted(Comparator.comparing(Journey::id))
                .map(j -> journeyReport(j, inPeriod, coverage, minSample, candidates.get(j.id()),
                        releases.stream().filter(r -> r.journey().equals(j.id())).findFirst().orElse(null)))
                .toList());
        return out;
    }

    private static Map<String, Object> journeyReport(Journey journey, List<Row> rows, List<Covered> coverage, int minSample,
            Journey candidate, Release release) {
        List<Row> own = rows.stream().filter(r -> r.journey().equals(journey.id())).toList();
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("id", journey.id());
        out.put("name", journey.name());
        out.put("version", journey.version());
        out.put("tier", journey.tier());
        out.putAll(measure(journey, own, journey.health(), coverage, minSample));
        out.put("release", candidate == null || release == null ? null : compare(journey, candidate, release, own, coverage, minSample));
        return out;
    }

    /**
     * The current version and its candidate side by side, over the instances started since the candidate
     * first got a share, so both are measured over the same time and against the same thresholds.
     */
    private static Map<String, Object> compare(Journey current, Journey candidate, Release release, List<Row> rows, List<Covered> coverage,
            int minSample) {
        String since = null;
        for (Release.Change c : release.changes()) if (c.share() > 0) since = c.at();
        Instant from = since == null ? null : Instant.parse(since);
        List<Map<String, Object>> versions = new ArrayList<>();
        for (Journey j : List.of(current, candidate)) {
            List<Row> own = rows.stream()
                    .filter(r -> from != null && r.version() == j.version() && !Instant.parse(r.createdAt()).isBefore(from))
                    .toList();
            Map<String, Object> v = new LinkedHashMap<>();
            v.put("version", j.version());
            v.putAll(measure(j, own, current.health(), coverage, minSample));
            versions.add(v);
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("candidate", candidate.version());
        out.put("share", release.share());
        out.put("since", since);
        out.put("versions", versions);
        return out;
    }

    /** One version's transitions and coverage, and the instances given, rated against the thresholds given. */
    private static Map<String, Object> measure(Journey journey, List<Row> own, Map<String, Threshold> health, List<Covered> coverage,
            int minSample) {
        // An instance that ended without success after the app could not draw one of its steps is
        // left behind by the app, not the journey: it is reported apart, and not rated.
        long shown = own.stream().filter(r -> r.fallbacks() > 0).count();
        long stranded = own.stream().filter(Row::stranded).count();
        List<Row> finished = own.stream().filter(r -> r.fin() && !r.stranded()).toList();
        List<Row> succeeded = finished.stream().filter(r -> "success".equals(r.outcome())).toList();
        // Time spent on a fallback step, waiting for the app to update, is not the journey's.
        List<Double> minutes = succeeded.stream()
                .map(r -> (Instant.parse(r.updatedAt()).toEpochMilli() - Instant.parse(r.createdAt()).toEpochMilli() - r.fallbackMs())
                        / 60_000.0)
                .toList();

        List<Edge> all = transitions(journey);
        Set<Edge> seen = coverage.stream()
                .filter(c -> c.journey().equals(journey.id()) && c.version() == journey.version())
                .map(Covered::edge)
                .collect(Collectors.toSet());
        boolean covered = !seen.isEmpty();
        long tested = all.stream().filter(seen::contains).count();

        Map<String, Object[]> measured = new LinkedHashMap<>();
        measured.put("effectiveness", new Object[] {
            finished.isEmpty() ? null : (double) succeeded.size() / finished.size(),
            counts("started", own.size(), "finished", finished.size(), "succeeded", succeeded.size()), true});
        measured.put("efficiency", new Object[] {median(minutes), counts("succeeded", minutes.size()), true});
        measured.put("satisfaction", new Object[] {null, counts(), false});
        measured.put("coverage", new Object[] {
            covered ? (double) tested / all.size() : null, counts("tested", tested, "total", all.size()), false});
        measured.put("inclusion", new Object[] {null, counts(), false});

        List<Map<String, Object>> dimensions = new ArrayList<>();
        List<String> ratings = new ArrayList<>();
        for (String dimension : DIMENSIONS) {
            Threshold t = health == null ? null : health.get(dimension);
            String better = t == null ? null : METRICS.get(t.metric()).better();
            Object[] m = measured.get(dimension);
            Double value = (Double) m[0];
            String status;
            if (t == null || value == null) status = "no data";
            else if ((Boolean) m[2] && finished.size() < minSample) status = "too few";
            else status = rate(value, better, t);
            if (RATINGS.contains(status)) ratings.add(status);
            Map<String, Object> d = new LinkedHashMap<>();
            d.put("dimension", dimension);
            d.put("metric", t == null ? null : t.metric());
            d.put("better", better);
            d.put("green", t == null ? null : t.green());
            d.put("amber", t == null ? null : t.amber());
            d.put("value", value);
            d.put("status", status);
            d.put("counts", m[1]);
            dimensions.add(d);
        }

        Map<String, Map<String, Object>> channels = new LinkedHashMap<>();
        for (Row r : own) {
            Map<String, Object> c = channels.computeIfAbsent(r.channel(), k -> {
                Map<String, Object> n = new LinkedHashMap<>();
                n.put("channel", k);
                n.put("started", 0);
                n.put("finished", 0);
                n.put("succeeded", 0);
                return n;
            });
            c.put("started", (int) c.get("started") + 1);
            if (r.stranded()) continue;
            if (r.fin()) c.put("finished", (int) c.get("finished") + 1);
            if (r.fin() && "success".equals(r.outcome())) c.put("succeeded", (int) c.get("succeeded") + 1);
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("overall", ratings.isEmpty() ? "no data" : RATINGS.get(ratings.stream().mapToInt(RATINGS::indexOf).max().getAsInt()));
        out.put("rated", ratings.size());
        out.put("dimensions", dimensions);
        out.put("untested", !covered ? List.of() : all.stream().filter(e -> !seen.contains(e)).map(e -> {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("from", e.from());
            m.put("event", e.event());
            m.put("to", e.to());
            return m;
        }).toList());
        out.put("channels", channels.values().stream()
                .sorted(Comparator.comparing((Map<String, Object> c) -> -(int) c.get("started"))
                        .thenComparing(c -> (String) c.get("channel")))
                .toList());
        Map<String, Object> fallbacks = new LinkedHashMap<>();
        fallbacks.put("instances", (int) shown);
        fallbacks.put("stranded", (int) stranded);
        out.put("fallbacks", fallbacks);
        return out;
    }

    private static Map<String, Object> counts(Object... pairs) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (int i = 0; i < pairs.length; i += 2) out.put((String) pairs[i], pairs[i + 1]);
        return out;
    }

    private static String rate(double value, String better, Threshold t) {
        double green = t.green().doubleValue();
        double amber = t.amber().doubleValue();
        if (better.equals("higher")) return value >= green ? "green" : value >= amber ? "amber" : "red";
        return value <= green ? "green" : value <= amber ? "amber" : "red";
    }

    private static Double median(List<Double> values) {
        if (values.isEmpty()) return null;
        List<Double> sorted = values.stream().sorted().toList();
        int mid = sorted.size() / 2;
        return sorted.size() % 2 == 1 ? sorted.get(mid) : (sorted.get(mid - 1) + sorted.get(mid)) / 2;
    }

    // The dashboard as a plain HTML page: one table, a row per journey and dimension.
    @SuppressWarnings("unchecked")
    static String html(Map<String, Object> r) {
        StringBuilder rows = new StringBuilder();
        for (Object o : (List<Object>) r.get("journeys")) {
            Map<String, Object> j = (Map<String, Object>) o;
            String tier = j.get("tier") == null ? "" : " · " + esc(j.get("tier"));
            section(rows, esc(j.get("id")) + " " + esc(j.get("name")) + " <small>v" + j.get("version") + tier + "</small>", j);
            if (!(j.get("release") instanceof Map<?, ?> release)) continue;
            String since = release.get("since") == null ? ", not released yet" : ", since " + ((String) release.get("since")).substring(0, 10);
            for (Object vo : (List<Object>) release.get("versions")) {
                Map<String, Object> v = (Map<String, Object>) vo;
                String what = v.get("version").equals(release.get("candidate"))
                        ? "candidate, " + num(release.get("share")) + " % of new instances" : "current";
                section(rows, esc(j.get("id")) + " v" + v.get("version") + " <small>" + what + since + "</small>", v);
            }
        }
        return """
                <!doctype html>
                <html lang="en">
                <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <title>Journey health</title>
                <style>
                body { font: 15px/1.5 system-ui, sans-serif; margin: 2rem; color: #1a1d23; }
                table { border-collapse: collapse; width: 100%; }
                th, td { text-align: left; padding: 0.35rem 0.6rem; border-bottom: 1px solid #d3d8df; vertical-align: top; }
                thead th { border-bottom: 2px solid #7b8494; }
                tr.journey th, tr.journey td { padding-top: 1.2rem; font-size: 1.05rem; }
                .num { text-align: right; font-variant-numeric: tabular-nums; }
                small, .no-data, .too-few { color: #525a68; }
                .green { color: #11663a; font-weight: 600; }
                .amber { color: #8a5300; font-weight: 600; }
                .red { color: #b3261e; font-weight: 600; }
                </style>
                </head>
                <body>
                <h1>Journey health</h1>
                """
                + "<p>" + ((String) r.get("since")).substring(0, 10) + " to " + ((String) r.get("until")).substring(0, 10) + " (" + num(r.get("days"))
                + " days). Effectiveness and efficiency need " + r.get("minSample") + " finished instances. Coverage from "
                + r.get("coverageEvents") + " test events.</p>\n<table>\n"
                + "<thead><tr><th scope=\"col\">Journey</th><th scope=\"col\">Dimension</th><th scope=\"col\">Metric</th><th scope=\"col\" class=\"num\">Value</th>"
                + "<th scope=\"col\">Thresholds</th><th scope=\"col\">Counts</th><th scope=\"col\">Status</th></tr></thead>\n"
                + rows + "</table>\n</body>\n</html>\n";
    }

    @SuppressWarnings("unchecked")
    private static void section(StringBuilder rows, String title, Map<String, Object> j) {
        rows.append("<tbody>\n<tr class=\"journey\"><th scope=\"rowgroup\" colspan=\"6\">").append(title).append("</th>")
                .append("<td class=\"").append(css(j.get("overall"))).append("\">").append(j.get("overall"))
                .append(" <small>(").append(j.get("rated")).append(" of 5 rated)</small></td></tr>\n");
        List<String> dims = new ArrayList<>();
        for (Object dobj : (List<Object>) j.get("dimensions")) {
            Map<String, Object> d = (Map<String, Object>) dobj;
            String op = "higher".equals(d.get("better")) ? "≥" : "≤";
            String threshold = d.get("green") == null ? "" : "green " + op + " " + num(d.get("green")) + ", amber " + op + " " + num(d.get("amber"));
            String counts = ((Map<String, Object>) d.get("counts")).entrySet().stream()
                    .map(e -> e.getKey() + " " + e.getValue()).collect(Collectors.joining(", "));
            dims.add("<tr><td></td><td>" + d.get("dimension") + "</td><td><code>" + esc(d.get("metric") == null ? "" : d.get("metric"))
                    + "</code></td><td class=\"num\">" + (d.get("value") == null ? "–" : num(d.get("value"))) + "</td><td>" + threshold
                    + "</td><td>" + counts + "</td><td class=\"" + css(d.get("status")) + "\">" + d.get("status") + "</td></tr>");
        }
        rows.append(String.join("\n", dims)).append('\n');
        List<Object> untested = (List<Object>) j.get("untested");
        if (!untested.isEmpty()) {
            rows.append("<tr><td></td><td colspan=\"6\">Untested: ").append(untested.stream().map(u -> {
                Map<String, Object> e = (Map<String, Object>) u;
                return "<code>" + esc(e.get("from") == null ? "(start)" : e.get("from")) + " —" + esc(e.get("event")) + "→ " + esc(e.get("to")) + "</code>";
            }).collect(Collectors.joining(", "))).append("</td></tr>");
        }
        List<Object> channels = (List<Object>) j.get("channels");
        if (!channels.isEmpty()) {
            rows.append("<tr><td></td><td colspan=\"6\">By channel: ").append(channels.stream().map(co -> {
                Map<String, Object> c = (Map<String, Object>) co;
                return esc(c.get("channel")) + " " + c.get("started") + " started, " + c.get("finished") + " finished, " + c.get("succeeded") + " succeeded";
            }).collect(Collectors.joining("; "))).append("</td></tr>");
        }
        Map<String, Object> fallbacks = (Map<String, Object>) j.get("fallbacks");
        if ((int) fallbacks.get("instances") > 0) {
            rows.append("<tr><td></td><td colspan=\"6\">Fallbacks: ").append(fallbacks.get("instances"))
                    .append(" shown a step the app could not draw, ").append(fallbacks.get("stranded"))
                    .append(" of them ended without success and are not rated</td></tr>");
        }
        rows.append("\n</tbody>\n");
    }

    private static String css(Object status) {
        return String.valueOf(status).replace(' ', '-');
    }

    private static String num(Object n) {
        double d = ((Number) n).doubleValue();
        return d == Math.rint(d) ? Long.toString((long) d) : String.format(java.util.Locale.ROOT, "%.2f", d);
    }

    private static String esc(Object s) {
        return String.valueOf(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&#39;");
    }
}
