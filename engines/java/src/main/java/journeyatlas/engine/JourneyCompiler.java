package journeyatlas.engine;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** Compiles journey definitions into the form the interpreter runs, applying every validation rule. */
final class JourneyCompiler {
    record Result(Journey journey, List<String> errors) {}

    private static final Set<String> STRICT_TIERS = Set.of("golden", "core");

    private final Schemas schemas;
    private final Copy copy;
    private final Registry registry;

    JourneyCompiler(Schemas schemas, Copy copy, Registry registry) {
        this.schemas = schemas;
        this.copy = copy;
        this.registry = registry;
    }

    Result compile(Object rawValue) {
        if (!(rawValue instanceof Map)) return new Result(null, List.of("journey must be a JSON object"));
        Map<String, Object> raw = Json.obj(rawValue);
        String id = raw.get("id") instanceof String s ? s : "(no id)";
        List<String> errors = new ArrayList<>();
        Errors err = msg -> errors.add(id + ": " + msg);

        if (!(raw.get("id") instanceof String)) err.add("id is required");
        if (!(raw.get("version") instanceof Integer)) err.add("version must be an integer");
        if (!(raw.get("locales") instanceof List<?> locales) || locales.isEmpty()) err.add("locales must list at least one locale");
        if (raw.containsKey("path")) {
            if (!(raw.get("path") instanceof String path) || !PATH.matcher(path).matches()) {
                err.add("path must be lower-case letters and digits, in words joined by single hyphens");
            } else if (RESERVED_PATHS.contains(path)) err.add("path \"" + path + "\" is reserved");
        }
        if (!(raw.get("machine") instanceof Map<?, ?> machineMap) || !(machineMap.get("states") instanceof Map)) {
            err.add("machine.states is required");
            return new Result(null, errors);
        }
        Map<String, Object> machine = Json.obj(machineMap);
        Map<String, Object> rawStates = Json.obj(machine.get("states"));
        Set<String> stateNames = rawStates.keySet();
        Object initial = machine.get("initial");
        if (!stateNames.contains(initial)) err.add("machine.initial \"" + initial + "\" is not a state");
        Set<String> declaredGuards = Json.objOrEmpty(machine.get("guards")).keySet();

        // anyState: entries with "after" are timers; the rest are events allowed in every non-final state.
        Map<String, Journey.Transition> anyEvents = new LinkedHashMap<>();
        List<Journey.Timer> timers = new ArrayList<>();
        Json.objOrEmpty(machine.get("anyState")).forEach((event, t) -> {
            String at = "machine.anyState." + event;
            if (t instanceof Map<?, ?> m && m.containsKey("after")) {
                Long ms = Durations.parse(m.get("after"));
                if (ms == null) err.add(at + ".after: \"" + m.get("after") + "\" is not a supported ISO 8601 duration");
                if (!stateNames.contains(m.get("target"))) err.add(at + ": target \"" + m.get("target") + "\" is not a state");
                Object pauses = m.get("pausesOnFallback");
                if (pauses != null && !(pauses instanceof Boolean)) err.add(at + ".pausesOnFallback: must be true or false");
                timers.add(new Journey.Timer(event, ms == null ? 0 : ms, String.valueOf(m.get("target")), !Boolean.FALSE.equals(pauses)));
            } else {
                Journey.Transition tr = transition(t, at, stateNames, declaredGuards, err);
                if (tr != null) anyEvents.put(event, tr);
            }
        });

        Map<String, Journey.State> states = new LinkedHashMap<>();
        List<Schemas.Use> usedKeys = new ArrayList<>();
        rawStates.forEach((name, value) -> {
            String at = "machine.states." + name;
            Map<String, Object> s = Json.objOrEmpty(value);
            boolean fin = "final".equals(s.get("type"));
            Map<String, Journey.Transition> on = new LinkedHashMap<>();
            Json.objOrEmpty(s.get("on")).forEach((event, t) -> {
                Journey.Transition tr = transition(t, at + ".on." + event, stateNames, declaredGuards, err);
                if (tr != null) on.put(event, tr);
            });
            // A decision state: "always" instead of "on" and a view.
            List<Journey.Transition> always = null;
            if (s.containsKey("always")) {
                if (!(s.get("always") instanceof List<?> list) || list.isEmpty()) {
                    err.add(at + ".always: must be a list of transitions");
                } else {
                    always = new ArrayList<>();
                    for (int i = 0; i < list.size(); i++) {
                        Journey.Transition tr = transition(list.get(i), at + ".always[" + i + "]", stateNames, declaredGuards, err);
                        if (tr == null) continue;
                        if (tr.invoke() != null || tr.onError() != null) {
                            err.add(at + ".always[" + i + "]: a decision cannot invoke a side effect");
                        }
                        always.add(tr);
                    }
                    if (!always.isEmpty() && always.get(always.size() - 1).guard() != null) {
                        err.add(at + ".always: the last entry needs no guard, so the decision always moves on");
                    }
                    if (fin || !on.isEmpty() || s.containsKey("view") || s.containsKey("load") || s.containsKey("title")) {
                        err.add(at + ": a decision state has only \"always\", no \"on\", view, title, load or final type");
                    }
                    if (name.equals(initial)) err.add(at + ": the initial state cannot be a decision state");
                }
            }
            if (fin && !on.isEmpty()) err.add(at + ": a final state cannot have transitions");
            // A call state: another journey runs, and its outcome picks where this one goes on.
            Journey.Call call = null;
            if (s.containsKey("call")) {
                call = checkCall(s.get("call"), at + ".call", stateNames, Json.objOrEmpty(raw.get("context")).keySet(), err);
                if (List.of("on", "always", "view", "title", "load", "onLoadError", "type").stream().anyMatch(s::containsKey)) {
                    err.add(at + ": a call state has only \"call\", no \"on\", \"always\", view, title, load or final type");
                }
                if (name.equals(initial)) err.add(at + ": the initial state cannot be a call state");
            }
            if (!fin && always == null && !s.containsKey("call") && on.isEmpty()) err.add(at + ": dead end; a state that is not final needs a transition");
            Schemas.Found found = new Schemas.Found();
            if (s.containsKey("view")) {
                schemas.validate(s.get("view"), at + ".view", found);
                found.errors.forEach(err::add);
                for (Schemas.Use action : found.actions) {
                    if (!on.containsKey(action.name()) && !anyEvents.containsKey(action.name())) {
                        err.add(action.at() + ": action \"" + action.name() + "\" is not a transition of " + name);
                    }
                }
                usedKeys.addAll(found.copyKeys);
            }
            // What the state is called, for a page title: copy, as a view's text props are.
            Map<String, Object> title = null;
            if (s.containsKey("title")) {
                if (!(s.get("title") instanceof Map<?, ?> t) || !(t.get("key") instanceof String key)) {
                    err.add(at + ".title: must be a copy key, such as { \"key\": \"...\" }");
                } else if (t.containsKey("args") && (!(t.get("args") instanceof Map<?, ?> args) || !args.values().stream().allMatch(v -> v instanceof String))) {
                    err.add(at + ".title.args: must map argument names to context paths");
                } else {
                    title = Json.obj(t);
                    usedKeys.add(new Schemas.Use(key, at + ".title"));
                }
            }
            // Context data providers, run whenever an instance comes to rest here.
            List<String> load = List.of();
            if (s.containsKey("load")) {
                Object names = s.get("load") instanceof String one ? List.of(one) : s.get("load");
                if (!(names instanceof List<?> list) || list.isEmpty() || !list.stream().allMatch(n -> n instanceof String)) {
                    err.add(at + ".load: must be a provider name or a list of them");
                } else {
                    load = list.stream().map(String.class::cast).toList();
                    for (String p : load) {
                        if (!registry.providers().containsKey(p)) err.add(at + ".load: provider \"" + p + "\" has no implementation in this engine");
                    }
                }
            }
            String onLoadError = s.get("onLoadError") instanceof String o ? o : null;
            if (s.containsKey("onLoadError")) {
                if (onLoadError == null || !stateNames.contains(onLoadError)) err.add(at + ".onLoadError: \"" + s.get("onLoadError") + "\" is not a state");
                if (!s.containsKey("load")) err.add(at + ".onLoadError: only a state with \"load\" can have onLoadError");
            }
            // A final state may go on to another journey, starting it with values from this one's context.
            Journey.Then then = null;
            if (s.containsKey("then")) {
                Map<String, Object> t = Json.objOrEmpty(s.get("then"));
                Map<String, Object> mapping = Json.objOrEmpty(t.get("context"));
                if (!fin) err.add(at + ".then: only a final state can go on to another journey");
                else if (!(t.get("journey") instanceof String nj) || nj.isEmpty()) err.add(at + ".then.journey: must name a journey");
                else if (t.containsKey("context") && (mapping.isEmpty() || mapping.values().stream().anyMatch(v -> !(v instanceof String)))) {
                    err.add(at + ".then.context: must map context paths of " + nj + " to context paths of this journey");
                } else {
                    Set<String> keys = Json.objOrEmpty(raw.get("context")).keySet();
                    Map<String, String> context = new LinkedHashMap<>();
                    mapping.forEach((to, from) -> {
                        if (!keys.contains(((String) from).split("\\.")[0])) err.add(at + ".then.context: \"" + from + "\" is not in this journey's context");
                        context.put(to, (String) from);
                    });
                    then = new Journey.Then(nj, Map.copyOf(context));
                }
            }
            Map<String, Object> view = s.get("view") instanceof Map<?, ?> v ? Json.obj(v) : null;
            states.put(name, new Journey.State(name, fin, fin ? (String) s.get("outcome") : null, title, view, on, always, found.inputs,
                    load, onLoadError, then, call));
        });

        // Reachability from the initial state; anyState targets are reachable once any non-final state is.
        Set<String> reached = new HashSet<>();
        Deque<String> queue = new ArrayDeque<>();
        if (initial instanceof String i && states.containsKey(i)) queue.add(i);
        while (!queue.isEmpty()) {
            String name = queue.poll();
            if (!reached.add(name)) continue;
            Journey.State s = states.get(name);
            List<String> next = new ArrayList<>();
            s.on().values().forEach(t -> {
                next.add(t.target());
                next.add(t.onError());
            });
            if (s.always() != null) s.always().forEach(t -> next.add(t.target()));
            next.add(s.onLoadError());
            if (s.call() != null) {
                s.call().on().values().forEach(t -> next.add(t.target()));
                next.add(s.call().onError());
            }
            if (!s.fin()) {
                if (s.call() == null) {
                    anyEvents.values().forEach(t -> {
                        next.add(t.target());
                        next.add(t.onError());
                    });
                }
                timers.forEach(t -> next.add(t.target()));
            }
            next.stream().filter(n -> n != null && states.containsKey(n) && !reached.contains(n)).forEach(queue::add);
        }
        for (String name : stateNames) {
            if (!reached.contains(name)) err.add("machine.states." + name + ": unreachable from " + initial);
        }

        // Decision states that lead to each other in a loop would never come to rest.
        for (Journey.State start : states.values()) {
            if (start.always() != null && loopsBack(start.name(), start.name(), new HashSet<>(), states)) {
                err.add("machine.states." + start.name() + ".always: decision states lead back to " + start.name() + " in a loop");
            }
        }

        // A failed load moves the instance once: its fallback loads nothing and decides nothing, so it rests there.
        for (Journey.State s : states.values()) {
            checkFallback("machine.states." + s.name() + ".onLoadError", s.onLoadError(), states, err);
            // The same holds for a call that fails.
            if (s.call() != null) checkFallback("machine.states." + s.name() + ".call.onError", s.call().onError(), states, err);
        }

        Object tier = raw.get("tier");
        for (Schemas.Use use : usedKeys) {
            if (!copy.has(use.name())) {
                err.add(use.at() + ": copy key \"" + use.name() + "\" is not in the catalog");
            } else if (tier != null && STRICT_TIERS.contains(tier) && raw.get("locales") instanceof List<?> locales) {
                for (Object locale : locales) {
                    if (!copy.hasLocale(use.name(), (String) locale)) {
                        err.add(use.at() + ": copy key \"" + use.name() + "\" has no \"" + locale + "\" text, required for " + tier + " journeys");
                    }
                }
            }
        }

        Set<String> events = new HashSet<>(anyEvents.keySet());
        states.values().forEach(s -> events.addAll(s.on().keySet()));
        Map<String, String> stageOf = checkStages(raw.get("stages"), stateNames, events, err);
        Map<String, Health.Threshold> health = Health.check(raw.get("health"), err::add);
        List<List<String>> startContext = checkStartContext(raw, err);
        checkExamples(raw, err);
        List<Marks.Mark> marks = Marks.check(raw, err::add);
        Retention retention = Retention.check(raw, marks, err::add);

        if (!errors.isEmpty()) return new Result(null, errors);
        List<String> contextKeys = List.copyOf(Json.objOrEmpty(raw.get("context")).keySet());
        Map<String, List<Marks.Withheld>> withheld = new LinkedHashMap<>();
        states.forEach((name, s) -> withheld.put(name, Marks.withheldBy(marks, s.view(), contextKeys)));
        Journey journey = new Journey(
                id,
                raw.get("name") instanceof String n ? n : id,
                (Integer) raw.get("version"),
                (String) tier,
                raw.get("channels") instanceof List<?> c ? Json.list(c) : List.of(),
                Json.list(raw.get("locales")).stream().map(String::valueOf).toList(),
                contextKeys,
                startContext,
                marks,
                withheld,
                retention,
                raw.get("path") instanceof String path ? path : id,
                stageOf,
                (String) initial,
                states,
                anyEvents,
                timers,
                health,
                raw);
        return new Result(journey, errors);
    }

    private interface Errors {
        void add(String message);
    }

    private static void checkFallback(String at, String target, Map<String, Journey.State> states, Errors err) {
        Journey.State fallback = target == null ? null : states.get(target);
        if (fallback == null) return;
        if (fallback.always() != null) err.add(at + ": \"" + target + "\" is a decision state");
        if (fallback.call() != null) err.add(at + ": \"" + target + "\" is a call state");
        if (!fallback.load().isEmpty()) err.add(at + ": \"" + target + "\" has a load of its own");
    }

    /**
     * A state's call: the journey's name, the context it starts with, and a target for each outcome.
     * What needs the called journey itself is checked by callErrors.
     */
    private static Journey.Call checkCall(Object raw, String at, Set<String> stateNames, Set<String> contextKeys, Errors err) {
        Map<String, Object> c = Json.objOrEmpty(raw);
        if (!(c.get("journey") instanceof String called) || called.isEmpty()) {
            err.add(at + ".journey: must name a journey");
            return null;
        }
        Map<String, String> context = checkMapping(c, at + ".context", "must map context paths of " + called + " to context paths of this journey", err);
        context.values().forEach(from -> checkDeclared(from, contextKeys, "this journey", at + ".context", err::add));
        Map<String, Object> outcomes = Json.objOrEmpty(c.get("on"));
        if (outcomes.isEmpty()) err.add(at + ".on: must map the outcomes of " + called + " to where this journey goes on");
        Map<String, Journey.Return> on = new LinkedHashMap<>();
        outcomes.forEach((outcome, t) -> {
            String where = at + ".on." + outcome;
            Map<String, Object> tr = t instanceof String name ? Map.of("target", name) : Json.objOrEmpty(t);
            if (!(tr.get("target") instanceof String target)) {
                err.add(where + ": must be a state name or an object with a target");
                return;
            }
            if (!stateNames.contains(target)) err.add(where + ": target \"" + target + "\" is not a state");
            Map<String, String> taken = checkMapping(tr, where + ".context", "must map context paths of this journey to context paths of " + called, err);
            taken.keySet().forEach(to -> checkDeclared(to, contextKeys, "this journey", where + ".context", err::add));
            on.put(outcome, new Journey.Return(target, taken));
        });
        String onError = c.get("onError") instanceof String e ? e : null;
        if (onError == null || !stateNames.contains(onError)) err.add(at + ".onError: \"" + c.get("onError") + "\" is not a state");
        return new Journey.Call(called, context, on, onError);
    }

    private static Map<String, String> checkMapping(Map<String, Object> from, String at, String must, Errors err) {
        Map<String, String> out = new java.util.TreeMap<>();
        if (!from.containsKey("context")) return out;
        Map<String, Object> mapping = Json.objOrEmpty(from.get("context"));
        if (mapping.isEmpty() || !mapping.values().stream().allMatch(v -> v instanceof String)) {
            err.add(at + ": " + must);
            return out;
        }
        mapping.forEach((k, v) -> out.put(k, (String) v));
        return out;
    }

    private static void checkDeclared(String path, java.util.Collection<String> keys, String journey, String at, Errors err) {
        if (!keys.contains(path.split("\\.")[0])) err.add(at + ": \"" + path + "\" is not in " + journey + "'s context");
    }

    /** What a journey's {@code path} may be: lower-case words joined by single hyphens. */
    private static final java.util.regex.Pattern PATH = java.util.regex.Pattern.compile("[a-z0-9]+(?:-[a-z0-9]+)*");
    /** Paths the web renderer serves other things under. */
    private static final List<String> RESERVED_PATHS = List.of("journeys", "inspector", "assets");

    /** A journey's stages, when present: each names states the journey has, and no state is in two. */
    private static Map<String, String> checkStages(Object stages, Set<String> stateNames, Set<String> events, Errors err) {
        Map<String, String> stageOf = new LinkedHashMap<>();
        if (stages == null) return stageOf;
        if (!(stages instanceof List<?> list)) {
            err.add("stages must be a list of stages");
            return stageOf;
        }
        Set<String> ids = new HashSet<>();
        for (int i = 0; i < list.size(); i++) {
            String at = "stages[" + i + "]";
            if (!(list.get(i) instanceof Map<?, ?> stage) || !(stage.get("id") instanceof String sid) || sid.isEmpty()
                    || !(stage.get("states") instanceof List<?> states)) {
                err.add(at + " must have an id and a list of states");
                continue;
            }
            if (!ids.add(sid)) err.add(at + ": there is already a stage \"" + sid + "\"");
            for (Object state : states) {
                if (!(state instanceof String name) || !stateNames.contains(name)) err.add(at + ".states: \"" + state + "\" is not a state");
                else if (stageOf.containsKey(name)) err.add(at + ".states: \"" + name + "\" is already in stage \"" + stageOf.get(name) + "\"");
                else stageOf.put(name, sid);
            }
            // How the stage is entered from another one, such as by an address that names it.
            if (stage.containsKey("enter")) {
                if (!(stage.get("enter") instanceof Map<?, ?> enter) || !(enter.get("event") instanceof String event)) {
                    err.add(at + ".enter: must name an event, such as { \"event\": \"...\" }");
                } else if (!events.contains(event)) {
                    err.add(at + ".enter.event: \"" + event + "\" is not an event of any state");
                } else if (enter.containsKey("values") && !(enter.get("values") instanceof Map<?, ?>)) {
                    err.add(at + ".enter.values: must be an object of the values the event is sent");
                }
            }
        }
        return stageOf;
    }

    /**
     * What a journey's tier asks of its file. Not part of compiling it, so a version stored before the
     * tier asked for it still runs.
     */
    static List<String> tierErrors(Journey journey) {
        List<String> errors = new ArrayList<>();
        if (!"golden".equals(journey.raw().get("tier"))) return errors;
        if (!journey.raw().containsKey("data")) errors.add("data is missing: a golden journey must say which values are personal or sensitive, or {} for none");
        if (!journey.raw().containsKey("retention")) errors.add("retention is missing: a golden journey must say how long its instances are kept");
        return errors;
    }

    /** A candidate stands beside the loaded version of a journey: at the same path, with a version of its own that is to replace it. */
    static List<String> candidateErrors(Journey candidate, Map<String, Journey> journeys) {
        Journey current = journeys.get(candidate.id());
        if (current == null) return List.of("is a candidate for a journey that is not loaded");
        List<String> errors = new ArrayList<>();
        if (candidate.version() <= current.version()) errors.add("version: must be above the current version, " + current.version());
        if (!candidate.path().equals(current.path())) errors.add("path: must be the current version's, \"" + current.path() + "\"");
        return errors;
    }

    /** How a journey goes on to others and calls them, checked against those given. */
    static List<String> linkErrors(Journey journey, Map<String, Journey> journeys) {
        List<String> errors = new ArrayList<>(thenErrors(journey, journeys));
        errors.addAll(callErrors(journey, journeys));
        return errors;
    }

    /** A journey's path must not be another journey's path or id, or one of the two would never be found. */
    static List<String> pathErrors(Journey journey, Map<String, Journey> journeys) {
        List<String> errors = new ArrayList<>();
        for (Journey other : journeys.values()) {
            if (other.id().equals(journey.id())) continue;
            if (other.path().equals(journey.path())) errors.add("path: \"" + journey.path() + "\" is also " + other.id() + "'s path");
            else if (other.id().equals(journey.path())) errors.add("path: \"" + journey.path() + "\" is the id of another journey");
        }
        return errors;
    }

    /**
     * The journey's examples and each state's own: named contexts for previews, each using only keys the
     * journey declares. A state's examples sit beside the journey's, so their names must not repeat them.
     */
    private static void checkExamples(Map<String, Object> raw, Errors err) {
        Set<String> declared = Json.objOrEmpty(raw.get("context")).keySet();
        if (raw.containsKey("examples")) checkExamplesAt(raw.get("examples"), "examples", declared, err);
        Set<?> journeyExamples = raw.get("examples") instanceof Map<?, ?> m ? m.keySet() : Set.of();
        for (Map.Entry<String, Object> state : Json.objOrEmpty(Json.objOrEmpty(raw.get("machine")).get("states")).entrySet()) {
            if (!(state.getValue() instanceof Map<?, ?> s) || !s.containsKey("examples")) continue;
            String at = "machine.states." + state.getKey() + ".examples";
            checkExamplesAt(s.get("examples"), at, declared, err);
            if (!(s.get("examples") instanceof Map<?, ?> own)) continue;
            for (Object example : own.keySet()) {
                if (journeyExamples.contains(example)) err.add(at + "." + example + ": the journey has an example of that name");
            }
        }
    }

    /** The context paths a client may set when it starts an instance: none when the journey lists none. */
    private static List<List<String>> checkStartContext(Map<String, Object> raw, Errors err) {
        if (!raw.containsKey("startContext")) return List.of();
        if (!(raw.get("startContext") instanceof List<?> list)
                || !list.stream().allMatch(p -> p instanceof String s && !List.of(s.split("\\.", -1)).contains(""))) {
            err.add("startContext must be a list of context paths");
            return List.of();
        }
        Set<String> declared = Json.objOrEmpty(raw.get("context")).keySet();
        List<List<String>> paths = new ArrayList<>();
        for (Object p : list) {
            List<String> path = List.of(((String) p).split("\\."));
            if (!declared.contains(path.get(0))) err.add("startContext: \"" + p + "\" is not in this journey's context");
            paths.add(path);
        }
        return List.copyOf(paths);
    }

    private static void checkExamplesAt(Object value, String at, Set<String> declared, Errors err) {
        if (!(value instanceof Map<?, ?> examples)) {
            err.add(at + " must be an object of named contexts");
            return;
        }
        for (Map.Entry<?, ?> entry : examples.entrySet()) {
            if (!(entry.getValue() instanceof Map<?, ?> example)) {
                err.add(at + "." + entry.getKey() + " must be a JSON object");
                continue;
            }
            for (Object key : example.keySet()) {
                if (!declared.contains(key)) {
                    err.add(at + "." + entry.getKey() + ": \"" + key + "\" is not declared in the journey's context");
                }
            }
        }
    }

    private static boolean loopsBack(String start, String name, Set<String> seen, Map<String, Journey.State> states) {
        if (name.equals(start) && !seen.isEmpty()) return true;
        if (!seen.add(name)) return false;
        Journey.State s = states.get(name);
        if (s == null || s.always() == null) return false;
        for (Journey.Transition t : s.always()) {
            if (loopsBack(start, t.target(), seen, states)) return true;
        }
        return false;
    }

    private Journey.Transition transition(
            Object t, String at, Set<String> stateNames, Set<String> declaredGuards, Errors err) {
        Map<String, Object> tr;
        if (t instanceof String target) tr = Map.of("target", target);
        else if (t instanceof Map<?, ?> m && m.get("target") instanceof String) tr = Json.obj(m);
        else {
            err.add(at + ": must be a state name or an object with a target");
            return null;
        }
        String target = (String) tr.get("target");
        String guard = (String) tr.get("guard");
        String invoke = (String) tr.get("invoke");
        String onError = (String) tr.get("onError");
        Object checkRequired = tr.get("checkRequired");
        if (checkRequired != null && !(checkRequired instanceof Boolean)) err.add(at + ": checkRequired must be true or false");
        if (!stateNames.contains(target)) err.add(at + ": target \"" + target + "\" is not a state");
        if (onError != null && !stateNames.contains(onError)) err.add(at + ": onError \"" + onError + "\" is not a state");
        if (guard != null) {
            if (!declaredGuards.contains(guard)) err.add(at + ": guard \"" + guard + "\" is not declared in machine.guards");
            if (!registry.guards().containsKey(guard)) err.add(at + ": guard \"" + guard + "\" has no implementation in this engine");
        }
        if (invoke != null && !registry.services().containsKey(invoke)) {
            err.add(at + ": invoke \"" + invoke + "\" has no implementation in this engine");
        }
        return new Journey.Transition(target, guard, invoke, onError, !Boolean.FALSE.equals(checkRequired));
    }

    /** Where a journey's final states go on to: each must be among the journeys given, and take the context it is given. */
    static List<String> thenErrors(Journey journey, Map<String, Journey> journeys) {
        List<String> errors = new ArrayList<>();
        journey.states().values().stream().sorted((a, b) -> a.name().compareTo(b.name())).forEach(state -> {
            if (state.then() == null) return;
            String at = "machine.states." + state.name() + ".then";
            Journey next = journeys.get(state.then().journey());
            if (next == null) {
                errors.add(at + ".journey: \"" + state.then().journey() + "\" is not a journey");
                return;
            }
            state.then().context().keySet().stream().sorted().forEach(to -> {
                if (!next.contextKeys().contains(to.split("\\.")[0])) errors.add(at + ".context: \"" + to + "\" is not in " + next.id() + "'s context");
            });
            Marks.lost(state.then().context(), journey.marks(), next, at + ".context", errors::add);
        });
        return errors;
    }

    /**
     * The journeys a journey's states call: each must be among the journeys given, take the context it
     * is given and have the context taken from it, and end only in outcomes the call has a target for.
     */
    static List<String> callErrors(Journey journey, Map<String, Journey> journeys) {
        List<String> errors = new ArrayList<>();
        journey.states().values().stream().filter(s -> s.call() != null).sorted((a, b) -> a.name().compareTo(b.name())).forEach(state -> {
            Journey.Call call = state.call();
            String at = "machine.states." + state.name() + ".call";
            Journey called = journeys.get(call.journey());
            if (called == null) {
                errors.add(at + ".journey: \"" + call.journey() + "\" is not a journey");
                return;
            }
            call.context().keySet().forEach(to -> checkDeclared(to, called.contextKeys(), called.id(), at + ".context", errors::add));
            call.on().forEach((outcome, t) -> t.context().values()
                    .forEach(from -> checkDeclared(from, called.contextKeys(), called.id(), at + ".on." + outcome + ".context", errors::add)));
            Marks.lost(call.context(), journey.marks(), called, at + ".context", errors::add);
            call.on().forEach((outcome, t) -> Marks.lost(t.context(), called.marks(), journey, at + ".on." + outcome + ".context", errors::add));
            Set<String> missing = new java.util.TreeSet<>();
            called.states().values().stream().filter(Journey.State::fin).forEach(s -> {
                if (s.outcome() == null) errors.add(at + ".journey: " + called.id() + "'s final state \"" + s.name() + "\" has no outcome");
                else if (!call.on().containsKey(s.outcome())) missing.add(s.outcome());
            });
            missing.forEach(o -> errors.add(at + ".on: " + called.id() + " can end in \"" + o + "\", which has no target"));
        });
        return errors;
    }
}
