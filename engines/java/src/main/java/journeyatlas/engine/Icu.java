package journeyatlas.engine;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * A subset of ICU MessageFormat: {name}, {name, plural, =N {..} one {..} other {..}} with #, and
 * {name, select, a {..} other {..}}. Apostrophes are literal. See engines/README.md.
 */
final class Icu {
    sealed interface Node {}

    record Text(String text) implements Node {}

    record Pound() implements Node {}

    record Arg(String name) implements Node {}

    record Choice(boolean plural, String name, Map<String, List<Node>> cases) implements Node {}

    static final class SyntaxError extends RuntimeException {
        SyntaxError(String message) {
            super(message);
        }
    }

    private final String text;
    private int i;

    private Icu(String text) {
        this.text = text;
    }

    static List<Node> parse(String text) {
        Icu p = new Icu(text);
        List<Node> nodes = p.nodes(false);
        if (p.i < text.length()) throw new SyntaxError("unexpected \"" + text.charAt(p.i) + "\" at " + p.i);
        return nodes;
    }

    private List<Node> nodes(boolean inPlural) {
        List<Node> nodes = new ArrayList<>();
        StringBuilder lit = new StringBuilder();
        while (i < text.length()) {
            char c = text.charAt(i);
            if (c == '}') break;
            if (c == '{') {
                flush(nodes, lit);
                nodes.add(argument());
            } else if (c == '#' && inPlural) {
                flush(nodes, lit);
                nodes.add(new Pound());
                i++;
            } else {
                lit.append(c);
                i++;
            }
        }
        flush(nodes, lit);
        return nodes;
    }

    private static void flush(List<Node> nodes, StringBuilder lit) {
        if (!lit.isEmpty()) {
            nodes.add(new Text(lit.toString()));
            lit.setLength(0);
        }
    }

    private void skipWs() {
        while (i < text.length() && Character.isWhitespace(text.charAt(i))) i++;
    }

    private String word() {
        skipWs();
        int start = i;
        while (i < text.length() && !Character.isWhitespace(text.charAt(i)) && "{},".indexOf(text.charAt(i)) < 0) i++;
        if (i == start) throw new SyntaxError("expected a name at " + start);
        return text.substring(start, i);
    }

    private void expect(char c) {
        skipWs();
        if (i >= text.length() || text.charAt(i) != c) throw new SyntaxError("expected \"" + c + "\" at " + i);
        i++;
    }

    private Node argument() {
        expect('{');
        String name = word();
        skipWs();
        if (i < text.length() && text.charAt(i) == '}') {
            i++;
            return new Arg(name);
        }
        expect(',');
        String kind = word();
        if (!kind.equals("plural") && !kind.equals("select")) {
            throw new SyntaxError("unsupported argument type \"" + kind + "\"");
        }
        expect(',');
        Map<String, List<Node>> cases = new LinkedHashMap<>();
        while (true) {
            skipWs();
            if (i >= text.length()) throw new SyntaxError("unclosed argument");
            if (text.charAt(i) == '}') {
                i++;
                break;
            }
            String selector = word();
            expect('{');
            cases.put(selector, nodes(kind.equals("plural")));
            expect('}');
        }
        if (!cases.containsKey("other")) throw new SyntaxError(kind + " \"" + name + "\" needs an \"other\" case");
        return new Choice(kind.equals("plural"), name, cases);
    }

    static String format(List<Node> nodes, Map<String, Object> args) {
        return format(nodes, args, null);
    }

    private static String format(List<Node> nodes, Map<String, Object> args, Number pound) {
        StringBuilder out = new StringBuilder();
        for (Node n : nodes) {
            switch (n) {
                case Text t -> out.append(t.text());
                case Pound p -> out.append(value(pound));
                case Arg a -> {
                    Object v = args.get(a.name());
                    out.append(v == null ? "{" + a.name() + "}" : value(v));
                }
                case Choice c -> {
                    Object v = args.get(c.name());
                    if (v == null || (c.plural() && !(v instanceof Number))) {
                        out.append("{").append(c.name()).append("}");
                    } else if (c.plural()) {
                        Number num = (Number) v;
                        List<Node> chosen = c.cases().get("=" + value(num));
                        if (chosen == null && num.doubleValue() == 1) chosen = c.cases().get("one");
                        if (chosen == null) chosen = c.cases().get("other");
                        out.append(format(chosen, args, num));
                    } else {
                        out.append(format(c.cases().getOrDefault(value(v), c.cases().get("other")), args, pound));
                    }
                }
            }
        }
        return out.toString();
    }

    /** Formats a value the same way in every engine: integral numbers without a decimal point. */
    static String value(Object v) {
        return switch (v) {
            case null -> "null";
            case String s -> s;
            case Integer n -> n.toString();
            case Long n -> n.toString();
            case BigInteger n -> n.toString();
            case Number n -> {
                double d = n instanceof BigDecimal b ? b.doubleValue() : n.doubleValue();
                yield d == Math.rint(d) && Math.abs(d) < 1e15 ? Long.toString((long) d) : Double.toString(d);
            }
            case Boolean b -> b.toString();
            default -> Json.write(v);
        };
    }
}
