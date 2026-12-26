defmodule JourneyAtlas.Journeys do
  @moduledoc "Compiles journey definitions into the form the interpreter runs, applying every validation rule."
  alias JourneyAtlas.{Copy, Marks, Retention, Schemas, Util}

  @strict_tiers ["golden", "core"]

  @doc "Returns {:ok, journey} or {:error, errors}."
  def compile(raw, schemas, catalog, registry) when is_map(raw) do
    id = if is_binary(raw["id"]), do: raw["id"], else: "(no id)"
    machine = raw["machine"]

    if is_map(machine) and is_map(machine["states"]) do
      do_compile(raw, id, machine, schemas, catalog, registry)
    else
      {:error, header_errors(raw, id) ++ ["#{id}: machine.states is required"]}
    end
  end

  def compile(_raw, _schemas, _catalog, _registry),
    do: {:error, ["journey must be a JSON object"]}

  defp header_errors(raw, id) do
    [
      !is_binary(raw["id"]) && "#{id}: id is required",
      !is_integer(raw["version"]) && "#{id}: version must be an integer",
      !(is_list(raw["locales"]) and raw["locales"] != []) && "#{id}: locales must list at least one locale",
      path_error(raw["path"], id)
      | start_context_errors(raw, id)
    ]
    |> Enum.filter(& &1)
  end

  # What a journey's `path` may be: lower-case words joined by single hyphens, and not a path the
  # web renderer serves other things under.
  @path ~r/^[a-z0-9]+(?:-[a-z0-9]+)*$/
  @reserved_paths ["journeys", "inspector", "assets"]

  defp path_error(nil, _id), do: false

  defp path_error(path, id) do
    cond do
      not (is_binary(path) and Regex.match?(@path, path)) ->
        "#{id}: path must be lower-case letters and digits, in words joined by single hyphens"

      path in @reserved_paths ->
        "#{id}: path \"#{path}\" is reserved"

      true ->
        false
    end
  end

  # The context paths a client may set when it starts an instance, each split into its keys: none
  # when the journey lists none.
  defp start_context(nil), do: []
  defp start_context(paths), do: Enum.map(paths, &String.split(&1, "."))

  defp start_context_errors(%{"startContext" => paths} = raw, id) do
    if is_list(paths) and Enum.all?(paths, &(is_binary(&1) and "" not in String.split(&1, "."))) do
      declared = if is_map(raw["context"]), do: raw["context"], else: %{}

      for path <- paths,
          not Map.has_key?(declared, hd(String.split(path, "."))),
          do: "#{id}: startContext: \"#{path}\" is not in this journey's context"
    else
      ["#{id}: startContext must be a list of context paths"]
    end
  end

  defp start_context_errors(_raw, _id), do: []

  # A journey's stages, when present: each names states the journey has, and no state is in two.
  # Returns the stage of each state in one, and the errors.
  defp check_stages(nil, _id, _state_names, _events), do: {%{}, [], []}

  defp check_stages(stages, id, _state_names, _events) when not is_list(stages),
    do: {%{}, [], ["#{id}: stages must be a list of stages"]}

  defp check_stages(stages, id, state_names, events) do
    {stage_of, _ids, compiled, errors} =
      stages
      |> Enum.with_index()
      |> Enum.reduce({%{}, MapSet.new(), [], []}, fn {stage, i}, {stage_of, ids, compiled, errors} ->
        at = "#{id}: stages[#{i}]"

        if is_map(stage) and is_binary(stage["id"]) and stage["id"] != "" and is_list(stage["states"]) do
          errors = if MapSet.member?(ids, stage["id"]), do: ["#{at}: there is already a stage \"#{stage["id"]}\"" | errors], else: errors

          {stage_of, errors} =
            Enum.reduce(stage["states"], {stage_of, errors}, fn state, {stage_of, errors} ->
              cond do
                not (is_binary(state) and state in state_names) ->
                  {stage_of, ["#{at}.states: \"#{if is_binary(state), do: state, else: JSON.encode!(state)}\" is not a state" | errors]}

                Map.has_key?(stage_of, state) ->
                  {stage_of, ["#{at}.states: \"#{state}\" is already in stage \"#{stage_of[state]}\"" | errors]}

                true ->
                  {Map.put(stage_of, state, stage["id"]), errors}
              end
            end)

          {enter, errors} = check_enter(stage, at, events, errors)
          entry = %{id: stage["id"], states: Enum.filter(stage["states"], &is_binary/1), enter: enter}
          {stage_of, MapSet.put(ids, stage["id"]), [entry | compiled], errors}
        else
          {stage_of, ids, compiled, ["#{at} must have an id and a list of states" | errors]}
        end
      end)

    {stage_of, Enum.reverse(compiled), Enum.reverse(errors)}
  end

  # How a stage is entered from another one, such as by an address that names it.
  defp check_enter(stage, at, events, errors) do
    case Map.fetch(stage, "enter") do
      :error ->
        {nil, errors}

      {:ok, %{"event" => event} = e} when is_binary(event) ->
        values = Map.get(e, "values", %{})

        cond do
          not MapSet.member?(events, event) -> {nil, ["#{at}.enter.event: \"#{event}\" is not an event of any state" | errors]}
          not is_map(values) -> {nil, ["#{at}.enter.values: must be an object of the values the event is sent" | errors]}
          true -> {%{"event" => event, "values" => values}, errors}
        end

      {:ok, _} ->
        {nil, ["#{at}.enter: must name an event, such as { \"event\": \"...\" }" | errors]}
    end
  end

  defp do_compile(raw, id, machine, schemas, catalog, registry) do
    state_names = Map.keys(machine["states"])
    declared_guards = if is_map(machine["guards"]), do: Map.keys(machine["guards"]), else: []
    %{guards: guards, services: services, providers: providers} = registry
    errors = header_errors(raw, id) |> Enum.reverse()

    errors =
      if machine["initial"] in state_names,
        do: errors,
        else: ["#{id}: machine.initial \"#{machine["initial"]}\" is not a state" | errors]

    check = fn t, at, errors ->
      tr = if is_binary(t), do: %{"target" => t}, else: t

      if is_map(tr) and is_binary(tr["target"]) do
        errors =
          [
            tr["target"] not in state_names && "#{at}: target \"#{tr["target"]}\" is not a state",
            (Map.has_key?(tr, "onError") and tr["onError"] not in state_names) &&
              "#{at}: onError \"#{tr["onError"]}\" is not a state",
            (Map.has_key?(tr, "guard") and tr["guard"] not in declared_guards) &&
              "#{at}: guard \"#{tr["guard"]}\" is not declared in machine.guards",
            (Map.has_key?(tr, "guard") and not Map.has_key?(guards, tr["guard"])) &&
              "#{at}: guard \"#{tr["guard"]}\" has no implementation in this engine",
            (Map.has_key?(tr, "invoke") and not Map.has_key?(services, tr["invoke"])) &&
              "#{at}: invoke \"#{tr["invoke"]}\" has no implementation in this engine",
            (Map.has_key?(tr, "checkRequired") and not is_boolean(tr["checkRequired"])) &&
              "#{at}: checkRequired must be true or false"
          ]
          |> Enum.filter(& &1)
          |> Enum.map(&"#{id}: #{&1}")
          |> Enum.reverse(errors)

        {%{target: tr["target"], guard: tr["guard"], invoke: tr["invoke"], on_error: tr["onError"], check_required: tr["checkRequired"] != false}, errors}
      else
        {nil, ["#{id}: #{at}: must be a state name or an object with a target" | errors]}
      end
    end

    # anyState: entries with "after" are timers; the rest are events allowed in every non-final state.
    {any_events, timers, errors} =
      Enum.reduce(Map.get(machine, "anyState", %{}), {%{}, [], errors}, fn {event, t}, {events, timers, errors} ->
        at = "machine.anyState.#{event}"

        if is_map(t) and Map.has_key?(t, "after") do
          ms = Util.parse_duration(t["after"])

          errors =
            if ms == nil,
              do: ["#{id}: #{at}.after: \"#{t["after"]}\" is not a supported ISO 8601 duration" | errors],
              else: errors

          errors =
            if t["target"] in state_names,
              do: errors,
              else: ["#{id}: #{at}: target \"#{t["target"]}\" is not a state" | errors]

          errors =
            if Map.get(t, "pausesOnFallback", true) in [true, false],
              do: errors,
              else: ["#{id}: #{at}.pausesOnFallback: must be true or false" | errors]

          timer = %{event: event, after: ms, target: t["target"], pauses_on_fallback: t["pausesOnFallback"] != false}
          {events, timers ++ [timer], errors}
        else
          case check.(t, at, errors) do
            {nil, errors} -> {events, timers, errors}
            {tr, errors} -> {Map.put(events, event, tr), timers, errors}
          end
        end
      end)

    {states, used_keys, errors} =
      Enum.reduce(machine["states"], {%{}, [], errors}, fn {name, s}, {states, keys, errors} ->
        at = "machine.states.#{name}"
        final = s["type"] == "final"

        {on, errors} =
          Enum.reduce(Map.get(s, "on", %{}), {%{}, errors}, fn {event, t}, {on, errors} ->
            case check.(t, "#{at}.on.#{event}", errors) do
              {nil, errors} -> {on, errors}
              {tr, errors} -> {Map.put(on, event, tr), errors}
            end
          end)

        # A decision state: "always" instead of "on" and a view.
        {always, errors} = check_always(s, name, at, id, machine["initial"], final, on, check, errors)

        errors =
          cond do
            final and on != %{} -> ["#{id}: #{at}: a final state cannot have transitions" | errors]
            not final and always == nil and on == %{} and not Map.has_key?(s, "call") -> ["#{id}: #{at}: dead end; a state that is not final needs a transition" | errors]
            true -> errors
          end

        {found, errors} =
          if Map.has_key?(s, "view") do
            found = Schemas.validate(s["view"], "#{at}.view", schemas, Schemas.empty_found())

            action_errors =
              for {action, where} <- found.actions,
                  not Map.has_key?(on, action) and not Map.has_key?(any_events, action),
                  do: "#{id}: #{where}: action \"#{action}\" is not a transition of #{name}"

            {found, Enum.reverse(action_errors) ++ Enum.map(found.errors, &"#{id}: #{&1}") ++ errors}
          else
            {Schemas.empty_found(), errors}
          end

        {title, title_keys, errors} = check_title(s, at, id, errors)
        {load, on_load_error, errors} = check_load(s, at, id, state_names, providers, errors)
        {call, call_errors} = check_call(s, name, at, machine["initial"], state_names, Map.keys(raw["context"] || %{}))
        errors = Enum.reverse(Enum.map(call_errors, &"#{id}: #{&1}")) ++ errors
        {then, errors} = check_then(s, at, id, final, Map.keys(raw["context"] || %{}), errors)

        state = %{
          name: name,
          final: final,
          outcome: if(final, do: s["outcome"]),
          title: title,
          view: s["view"],
          on: on,
          always: always,
          inputs: found.inputs,
          load: load,
          on_load_error: on_load_error,
          then: then,
          call: call
        }

        {Map.put(states, name, state), keys ++ found.copy_keys ++ title_keys, errors}
      end)

    errors = reachability_errors(id, machine["initial"], states, any_events, timers) ++ errors
    errors = Enum.reverse(loop_errors(id, states)) ++ errors
    errors = Enum.reverse(fallback_errors(id, states)) ++ errors

    events = MapSet.new(Enum.flat_map(Map.values(states), &Map.keys(&1.on)) ++ Map.keys(any_events))
    {stage_of, stages, stage_errors} = check_stages(raw["stages"], id, state_names, events)
    errors = Enum.reverse(stage_errors) ++ errors
    {health, health_errors} = JourneyAtlas.Health.check(raw["health"])
    errors = Enum.reverse(Enum.map(health_errors, &"#{id}: #{&1}")) ++ errors
    errors = Enum.reverse(example_errors(id, raw)) ++ errors
    context_keys = Map.keys(raw["context"] || %{})
    {marks, mark_errors} = Marks.check(Map.get(raw, "data", :none), context_keys)
    errors = Enum.reverse(Enum.map(mark_errors, &"#{id}: #{&1}")) ++ errors
    {retention, retention_errors} = Retention.check(Map.get(raw, "retention", :none), marks)
    errors = Enum.reverse(Enum.map(retention_errors, &"#{id}: #{&1}")) ++ errors

    errors =
      Enum.reduce(used_keys, errors, fn {key, at}, errors ->
        cond do
          not Copy.has?(catalog, key) ->
            ["#{id}: #{at}: copy key \"#{key}\" is not in the catalog" | errors]

          raw["tier"] in @strict_tiers ->
            missing = Enum.reject(raw["locales"] || [], &Copy.has_locale?(catalog, key, &1))

            Enum.map(missing, &"#{id}: #{at}: copy key \"#{key}\" has no \"#{&1}\" text, required for #{raw["tier"]} journeys")
            |> Enum.reverse(errors)

          true ->
            errors
        end
      end)

    if errors == [] do
      {:ok,
       %{
         id: raw["id"],
         name: raw["name"] || raw["id"],
         version: raw["version"],
         tier: raw["tier"],
         channels: raw["channels"] || [],
         locales: raw["locales"],
         context_keys: context_keys,
         start_context: start_context(raw["startContext"]),
         # The context paths marked personal or sensitive, and for each state, the sensitive values its
         # view does not name, which its answers leave out.
         marks: marks,
         withheld: Map.new(states, fn {name, s} -> {name, Marks.withheld_by(marks, s.view, context_keys)} end),
         retention: retention,
         path: raw["path"] || raw["id"],
         stage_of: stage_of,
         stages: stages,
         initial: machine["initial"],
         states: states,
         any_events: any_events,
         timers: timers,
         health: health,
         raw: raw
       }}
    else
      {:error, Enum.reverse(errors)}
    end
  end

  # The journey's examples and each state's own: named contexts for previews, each using only keys
  # the journey declares. A state's examples sit beside the journey's, so their names must not repeat them.
  defp example_errors(id, raw) do
    declared = Map.keys(raw["context"] || %{})
    journey_examples = if is_map(raw["examples"]), do: Map.keys(raw["examples"]), else: []
    states = (is_map(raw["machine"]) && raw["machine"]["states"]) || %{}
    states = if is_map(states), do: states, else: %{}

    state_errors =
      states
      |> Enum.sort_by(fn {name, _} -> name end)
      |> Enum.flat_map(fn
        {name, state} when is_map(state) ->
          at = "machine.states.#{name}.examples"
          own = Map.get(state, "examples", :none)

          repeated =
            if is_map(own),
              do:
                for(
                  example <- Map.keys(own),
                  example in journey_examples,
                  do: "#{id}: #{at}.#{example}: the journey has an example of that name"
                ),
              else: []

          examples_at(id, at, own, declared) ++ repeated

        _ ->
          []
      end)

    examples_at(id, "examples", Map.get(raw, "examples", :none), declared) ++ state_errors
  end

  defp examples_at(_id, _at, :none, _declared), do: []

  defp examples_at(id, at, examples, declared) when is_map(examples) do
    Enum.flat_map(examples, fn
      {name, example} when is_map(example) ->
        for key <- Map.keys(example), key not in declared,
            do: "#{id}: #{at}.#{name}: \"#{key}\" is not declared in the journey's context"

      {name, _} ->
        ["#{id}: #{at}.#{name} must be a JSON object"]
    end)
  end

  defp examples_at(id, at, _, _declared), do: ["#{id}: #{at} must be an object of named contexts"]

  defp check_always(%{"always" => list} = s, name, at, id, initial, final, on, check, errors) do
    if not is_list(list) or list == [] do
      {nil, ["#{id}: #{at}.always: must be a list of transitions" | errors]}
    else
      {always, errors} =
        list
        |> Enum.with_index()
        |> Enum.reduce({[], errors}, fn {t, i}, {acc, errors} ->
          case check.(t, "#{at}.always[#{i}]", errors) do
            {nil, errors} ->
              {acc, errors}

            {tr, errors} ->
              errors =
                if tr.invoke != nil or tr.on_error != nil,
                  do: ["#{id}: #{at}.always[#{i}]: a decision cannot invoke a side effect" | errors],
                  else: errors

              {acc ++ [tr], errors}
          end
        end)

      errors =
        [
          (always != [] and List.last(always).guard != nil) &&
            "#{at}.always: the last entry needs no guard, so the decision always moves on",
          (final or on != %{} or Map.has_key?(s, "view") or Map.has_key?(s, "load") or Map.has_key?(s, "title")) &&
            "#{at}: a decision state has only \"always\", no \"on\", view, title, load or final type",
          name == initial && "#{at}: the initial state cannot be a decision state"
        ]
        |> Enum.filter(& &1)
        |> Enum.map(&"#{id}: #{&1}")
        |> Enum.reverse(errors)

      {always, errors}
    end
  end

  defp check_always(_s, _name, _at, _id, _initial, _final, _on, _check, errors), do: {nil, errors}

  # Context data providers, run whenever an instance comes to rest in the state.
  # A final state may go on to another journey, starting it with values from this one's context.
  defp check_then(s, at, id, final, context_keys, errors) do
    case Map.fetch(s, "then") do
      :error ->
        {nil, errors}

      {:ok, t} ->
        t = if is_map(t), do: t, else: %{}
        mapping = if is_map(t["context"]), do: t["context"], else: %{}

        cond do
          not final ->
            {nil, ["#{id}: #{at}.then: only a final state can go on to another journey" | errors]}

          not is_binary(t["journey"]) or t["journey"] == "" ->
            {nil, ["#{id}: #{at}.then.journey: must name a journey" | errors]}

          Map.has_key?(t, "context") and (mapping == %{} or Enum.any?(Map.values(mapping), &(not is_binary(&1)))) ->
            {nil, ["#{id}: #{at}.then.context: must map context paths of #{t["journey"]} to context paths of this journey" | errors]}

          true ->
            missing =
              for from <- Map.values(mapping),
                  hd(String.split(from, ".")) not in context_keys,
                  do: "#{id}: #{at}.then.context: \"#{from}\" is not in this journey's context"

            {%{journey: t["journey"], context: mapping}, Enum.reverse(missing) ++ errors}
        end
    end
  end

  # A call state: another journey runs, and its outcome picks where this one goes on. What needs the
  # called journey itself is checked by call_errors/2.
  defp check_call(%{"call" => c} = s, name, at, initial, state_names, context_keys) do
    misplaced =
      if(Enum.any?(~w(on always view title load onLoadError type), &Map.has_key?(s, &1)),
        do: ["#{at}: a call state has only \"call\", no \"on\", \"always\", view, title, load or final type"],
        else: []
      ) ++ if(name == initial, do: ["#{at}: the initial state cannot be a call state"], else: [])

    c = if is_map(c), do: c, else: %{}
    at = "#{at}.call"
    called = c["journey"]

    if not is_binary(called) or called == "" do
      {nil, misplaced ++ ["#{at}.journey: must name a journey"]}
    else
      {context, context_errors} =
        check_mapping(c, "#{at}.context", "must map context paths of #{called} to context paths of this journey", &Map.values/1, context_keys)

      outcomes = if is_map(c["on"]), do: c["on"], else: %{}
      none = if outcomes == %{}, do: ["#{at}.on: must map the outcomes of #{called} to where this journey goes on"], else: []

      {on, on_errors} =
        Enum.reduce(Enum.sort(outcomes), {%{}, []}, fn {outcome, t}, {on, errors} ->
          where = "#{at}.on.#{outcome}"

          case if(is_binary(t), do: %{"target" => t}, else: t) do
            %{"target" => target} = t when is_binary(target) ->
              unknown = if target in state_names, do: [], else: ["#{where}: target \"#{target}\" is not a state"]

              {mapping, mapping_errors} =
                check_mapping(t, "#{where}.context", "must map context paths of this journey to context paths of #{called}", &Map.keys/1, context_keys)

              {Map.put(on, outcome, %{target: target, context: mapping}), errors ++ unknown ++ mapping_errors}

            _ ->
              {on, errors ++ ["#{where}: must be a state name or an object with a target"]}
          end
        end)

      on_error = c["onError"]

      unknown =
        if is_binary(on_error) and on_error in state_names, do: [], else: ["#{at}.onError: #{inspect(on_error)} is not a state"]

      {%{journey: called, context: context, on: on, on_error: on_error}, misplaced ++ context_errors ++ none ++ on_errors ++ unknown}
    end
  end

  defp check_call(_s, _name, _at, _initial, _state_names, _context_keys), do: {nil, []}

  # A "context" that maps paths to paths, whose paths of this journey, as `own` picks them, it must declare.
  defp check_mapping(from, at, must, own, context_keys) do
    case Map.fetch(from, "context") do
      :error ->
        {%{}, []}

      {:ok, mapping} ->
        if is_map(mapping) and mapping != %{} and Enum.all?(Map.values(mapping), &is_binary/1) do
          {mapping,
           for(path <- own.(mapping), hd(String.split(path, ".")) not in context_keys, do: "#{at}: \"#{path}\" is not in this journey's context")}
        else
          {%{}, ["#{at}: #{must}"]}
        end
    end
  end

  # What the state is called, for a page title: copy, as a view's text props are.
  defp check_title(s, at, id, errors) do
    case Map.fetch(s, "title") do
      :error ->
        {nil, [], errors}

      {:ok, %{"key" => key} = t} when is_binary(key) ->
        args = Map.get(t, "args")

        if args == nil or (is_map(args) and Enum.all?(Map.values(args), &is_binary/1)),
          do: {t, [{key, "#{at}.title"}], errors},
          else: {nil, [], ["#{id}: #{at}.title.args: must map argument names to context paths" | errors]}

      {:ok, _} ->
        {nil, [], ["#{id}: #{at}.title: must be a copy key, such as { \"key\": \"...\" }" | errors]}
    end
  end

  defp check_load(s, at, id, state_names, providers, errors) do
    {load, errors} =
      case Map.get(s, "load") do
        nil ->
          {[], errors}

        names ->
          names = if is_binary(names), do: [names], else: names

          if is_list(names) and names != [] and Enum.all?(names, &is_binary/1) do
            missing =
              for p <- names,
                  not Map.has_key?(providers, p),
                  do: "#{id}: #{at}.load: provider \"#{p}\" has no implementation in this engine"

            {names, Enum.reverse(missing) ++ errors}
          else
            {[], ["#{id}: #{at}.load: must be a provider name or a list of them" | errors]}
          end
      end

    case Map.fetch(s, "onLoadError") do
      :error ->
        {load, nil, errors}

      {:ok, target} ->
        errors =
          [
            not (is_binary(target) and target in state_names) &&
              "#{at}.onLoadError: \"#{target}\" is not a state",
            not Map.has_key?(s, "load") &&
              "#{at}.onLoadError: only a state with \"load\" can have onLoadError"
          ]
          |> Enum.filter(& &1)
          |> Enum.map(&"#{id}: #{&1}")
          |> Enum.reverse(errors)

        {load, if(is_binary(target), do: target), errors}
    end
  end

  # A failed load moves the instance once: its fallback loads nothing and decides nothing, so it rests there.
  # The same holds for a call that fails.
  defp fallback_errors(id, states) do
    for {name, s} <- Enum.sort(states),
        {where, target} <- [{"onLoadError", s.on_load_error}, {"call.onError", s.call && s.call.on_error}],
        fallback = target && states[target],
        fallback != nil,
        message <- [
          fallback.always != nil && "\"#{target}\" is a decision state",
          fallback.call != nil && "\"#{target}\" is a call state",
          fallback.load != [] && "\"#{target}\" has a load of its own"
        ],
        message,
        do: "#{id}: machine.states.#{name}.#{where}: #{message}"
  end

  # Decision states that lead to each other in a loop would never come to rest.
  defp loop_errors(id, states) do
    for {name, %{always: always}} <- Enum.sort(states), always != nil, loops_back?(name, name, MapSet.new(), states),
        do: "#{id}: machine.states.#{name}.always: decision states lead back to #{name} in a loop"
  end

  defp loops_back?(start, name, seen, states) do
    cond do
      name == start and MapSet.size(seen) > 0 -> true
      MapSet.member?(seen, name) -> false
      true ->
        seen = MapSet.put(seen, name)
        always = (states[name] && states[name].always) || []
        Enum.any?(always, &loops_back?(start, &1.target, seen, states))
    end
  end

  # States reachable from the initial state; anyState targets are reachable once any non-final state is.
  defp reachability_errors(id, initial, states, any_events, timers) do
    if Map.has_key?(states, initial) do
      reached = walk([initial], MapSet.new(), states, any_events, timers)

      for {name, _} <- states, not MapSet.member?(reached, name),
          do: "#{id}: machine.states.#{name}: unreachable from #{initial}"
    else
      []
    end
  end

  defp walk([], reached, _states, _any, _timers), do: reached

  defp walk([name | rest], reached, states, any, timers) do
    if MapSet.member?(reached, name) or not Map.has_key?(states, name) do
      walk(rest, reached, states, any, timers)
    else
      s = states[name]

      own =
        Enum.flat_map(Map.values(s.on) ++ (s.always || []), &[&1.target, &1.on_error]) ++
          [s.on_load_error] ++
          if(s.call, do: [s.call.on_error | Enum.map(Map.values(s.call.on), & &1.target)], else: [])

      events = if s.final or s.call, do: [], else: Enum.flat_map(Map.values(any), &[&1.target, &1.on_error])
      global = if s.final, do: [], else: events ++ Enum.map(timers, & &1.target)

      next = Enum.filter(own ++ global, & &1)
      walk(rest ++ next, MapSet.put(reached, name), states, any, timers)
    end
  end

  @doc """
  What a journey's tier asks of its file. Not part of compiling it, so a version stored before the
  tier asked for it still runs.
  """
  def tier_errors(%{raw: %{"tier" => "golden"} = raw}) do
    for {key, error} <- [
          {"data", "data is missing: a golden journey must say which values are personal or sensitive, or {} for none"},
          {"retention", "retention is missing: a golden journey must say how long its instances are kept"}
        ],
        not is_map_key(raw, key),
        do: error
  end

  def tier_errors(_journey), do: []

  @doc "A candidate stands beside the loaded version of a journey: at the same path, with a version of its own that is to replace it."
  def candidate_errors(candidate, journeys) do
    case journeys[candidate.id] do
      nil ->
        ["is a candidate for a journey that is not loaded"]

      current ->
        if(candidate.version > current.version, do: [], else: ["version: must be above the current version, #{current.version}"]) ++
          if(candidate.path == current.path, do: [], else: ["path: must be the current version's, \"#{current.path}\""])
    end
  end

  @doc "A journey's path must not be another journey's path or id, or one of the two would never be found."
  def path_errors(journey, journeys) do
    for {_, other} <- Enum.sort(journeys), other.id != journey.id, reduce: [] do
      errors ->
        cond do
          other.path == journey.path -> errors ++ ["path: \"#{journey.path}\" is also #{other.id}'s path"]
          other.id == journey.path -> errors ++ ["path: \"#{journey.path}\" is the id of another journey"]
          true -> errors
        end
    end
  end

  @doc "Where a journey's final states go on to: each must be among `journeys`, and take the context it is given."
  def then_errors(journey, journeys) do
    for {name, %{then: then}} <- Enum.sort(journey.states),
        then != nil,
        error <- then_error(name, then, journeys[then.journey], journey.marks),
        do: error
  end

  defp then_error(name, then, nil, _marks), do: ["machine.states.#{name}.then.journey: \"#{then.journey}\" is not a journey"]

  defp then_error(name, then, next, marks) do
    at = "machine.states.#{name}.then.context"

    for(
      to <- Enum.sort(Map.keys(then.context)),
      hd(String.split(to, ".")) not in next.context_keys,
      do: "#{at}: \"#{to}\" is not in #{next.id}'s context"
    ) ++ Enum.map(Marks.lost(then.context, marks, next.marks, next.id), &"#{at}: #{&1}")
  end

  @doc """
  The journeys a journey's states call: each must be among `journeys`, take the context it is given
  and have the context taken from it, and end only in outcomes the call has a target for.
  """
  def call_errors(journey, journeys) do
    for {name, %{call: call}} <- Enum.sort(journey.states),
        call != nil,
        error <- call_error("machine.states.#{name}.call", call, journeys[call.journey], journey),
        do: error
  end

  defp call_error(at, call, nil, _caller), do: ["#{at}.journey: \"#{call.journey}\" is not a journey"]

  defp call_error(at, call, called, caller) do
    undeclared = fn paths, at ->
      for path <- Enum.sort(paths), hd(String.split(path, ".")) not in called.context_keys, do: "#{at}: \"#{path}\" is not in #{called.id}'s context"
    end

    finals = for {_, s} <- Enum.sort(called.states), s.final, do: s

    undeclared.(Map.keys(call.context), "#{at}.context") ++
      Enum.flat_map(Enum.sort(call.on), fn {outcome, t} -> undeclared.(Map.values(t.context), "#{at}.on.#{outcome}.context") end) ++
      Enum.map(Marks.lost(call.context, caller.marks, called.marks, called.id), &"#{at}.context: #{&1}") ++
      Enum.flat_map(Enum.sort(call.on), fn {outcome, t} ->
        Enum.map(Marks.lost(t.context, called.marks, caller.marks, caller.id), &"#{at}.on.#{outcome}.context: #{&1}")
      end) ++
      for(%{outcome: nil} = s <- finals, do: "#{at}.journey: #{called.id}'s final state \"#{s.name}\" has no outcome") ++
      for(
        outcome <- finals |> Enum.map(& &1.outcome) |> Enum.uniq(),
        outcome != nil and not Map.has_key?(call.on, outcome),
        do: "#{at}.on: #{called.id} can end in \"#{outcome}\", which has no target"
      )
  end
end
