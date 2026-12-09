defmodule JourneyAtlas.Journeys do
  @moduledoc "Compiles journey files into the form the interpreter runs, applying every validation rule."
  alias JourneyAtlas.{Copy, Handlers, Schemas, Util}

  @strict_tiers ["golden", "core"]

  def read_files(dirs) do
    for dir <- dirs,
        file <- dir |> File.ls!() |> Enum.filter(&String.ends_with?(&1, ".json")) |> Enum.sort() do
      path = Path.join(dir, file)
      {path, path |> File.read!() |> JSON.decode!()}
    end
  end

  @doc "Returns {:ok, journey} or {:error, errors}."
  def compile(raw, schemas, catalog) when is_map(raw) do
    id = if is_binary(raw["id"]), do: raw["id"], else: "(no id)"
    machine = raw["machine"]

    if is_map(machine) and is_map(machine["states"]) do
      do_compile(raw, id, machine, schemas, catalog)
    else
      {:error, header_errors(raw, id) ++ ["#{id}: machine.states is required"]}
    end
  end

  def compile(_raw, _schemas, _catalog), do: {:error, ["journey must be a JSON object"]}

  defp header_errors(raw, id) do
    [
      !is_binary(raw["id"]) && "#{id}: id is required",
      !is_integer(raw["version"]) && "#{id}: version must be an integer",
      !(is_list(raw["locales"]) and raw["locales"] != []) && "#{id}: locales must list at least one locale"
    ]
    |> Enum.filter(& &1)
  end

  defp do_compile(raw, id, machine, schemas, catalog) do
    state_names = Map.keys(machine["states"])
    declared_guards = if is_map(machine["guards"]), do: Map.keys(machine["guards"]), else: []
    guards = Handlers.guards()
    services = Handlers.services()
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
            Map.has_key?(tr, "onError") and tr["onError"] not in state_names &&
              "#{at}: onError \"#{tr["onError"]}\" is not a state",
            Map.has_key?(tr, "guard") and tr["guard"] not in declared_guards &&
              "#{at}: guard \"#{tr["guard"]}\" is not declared in machine.guards",
            Map.has_key?(tr, "guard") and not Map.has_key?(guards, tr["guard"]) &&
              "#{at}: guard \"#{tr["guard"]}\" has no implementation in this engine",
            Map.has_key?(tr, "invoke") and not Map.has_key?(services, tr["invoke"]) &&
              "#{at}: invoke \"#{tr["invoke"]}\" has no implementation in this engine"
          ]
          |> Enum.filter(& &1)
          |> Enum.map(&"#{id}: #{&1}")
          |> Enum.reverse(errors)

        {%{target: tr["target"], guard: tr["guard"], invoke: tr["invoke"], on_error: tr["onError"]}, errors}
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

          {events, timers ++ [%{event: event, after: ms, target: t["target"]}], errors}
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
            not final and always == nil and on == %{} -> ["#{id}: #{at}: dead end; a state that is not final needs a transition" | errors]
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

        state = %{
          name: name,
          final: final,
          outcome: if(final, do: s["outcome"]),
          view: s["view"],
          on: on,
          always: always,
          inputs: found.inputs
        }

        {Map.put(states, name, state), keys ++ found.copy_keys, errors}
      end)

    errors = reachability_errors(id, machine["initial"], states, any_events, timers) ++ errors
    errors = Enum.reverse(loop_errors(id, states)) ++ errors

    {health, health_errors} = JourneyAtlas.Health.check(raw["health"])
    errors = Enum.reverse(Enum.map(health_errors, &"#{id}: #{&1}")) ++ errors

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
         context_keys: Map.keys(raw["context"] || %{}),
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
          always != [] and List.last(always).guard != nil &&
            "#{at}.always: the last entry needs no guard, so the decision always moves on",
          (final or on != %{} or Map.has_key?(s, "view")) &&
            "#{at}: a decision state has only \"always\", no \"on\", view or final type",
          name == initial && "#{at}: the initial state cannot be a decision state"
        ]
        |> Enum.filter(& &1)
        |> Enum.map(&"#{id}: #{&1}")
        |> Enum.reverse(errors)

      {always, errors}
    end
  end

  defp check_always(_s, _name, _at, _id, _initial, _final, _on, _check, errors), do: {nil, errors}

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
      own = Enum.flat_map(Map.values(s.on) ++ (s.always || []), &[&1.target, &1.on_error])

      global =
        if s.final,
          do: [],
          else: Enum.flat_map(Map.values(any), &[&1.target, &1.on_error]) ++ Enum.map(timers, & &1.target)

      next = Enum.filter(own ++ global, & &1)
      walk(rest ++ next, MapSet.put(reached, name), states, any, timers)
    end
  end
end
