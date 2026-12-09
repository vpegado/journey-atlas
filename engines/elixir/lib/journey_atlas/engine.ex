defmodule JourneyAtlas.Engine do
  @moduledoc """
  The journey interpreter. Loading and validation, the transition rules, representations and
  analytics live here; `JourneyAtlas.Instance` runs one `gen_statem` per instance and calls
  `apply_event/4` and `fire_timer/1`, so events on one instance apply one at a time.
  """
  alias JourneyAtlas.{Copy, Handlers, Instance, Journeys, Problem, Schemas, Store, Util}

  @runtime {__MODULE__, :runtime}
  @pinned :journey_atlas_pinned

  ## Loading

  @doc "Loads schemas, copy and journeys. Returns {:ok, runtime} or {:error, errors}."
  def load(config) do
    schemas = Schemas.load(config.schema_dir)
    {catalog, copy_errors} = Copy.load(config.copy_files)

    {journeys, errors} =
      Enum.reduce(Journeys.read_files(config.journey_dirs), {%{}, copy_errors}, fn {file, raw}, {journeys, errors} ->
        case Journeys.compile(raw, schemas, catalog) do
          {:ok, j} ->
            dup = if Map.has_key?(journeys, j.id), do: ["#{file}: journey #{j.id} is defined twice"], else: []
            {Map.put(journeys, j.id, j), errors ++ dup}

          {:error, errs} ->
            {journeys, errors ++ Enum.map(errs, &"#{file}: #{&1}")}
        end
      end)

    if errors == [],
      do: {:ok, %{config: config, schemas: schemas, catalog: catalog, journeys: journeys}},
      else: {:error, errors}
  end

  def install(runtime) do
    :persistent_term.put(@runtime, runtime)
    if :ets.whereis(@pinned) == :undefined, do: :ets.new(@pinned, [:named_table, :public, read_concurrency: true])

    for j <- Map.values(runtime.journeys) do
      if Store.save_definition(j.id, j.version, JSON.encode!(j.raw)) do
        IO.puts(:stderr, "#{j.id} v#{j.version} changed without a version bump; running instances now use the new file")
      end
    end

    :ok
  end

  def runtime, do: :persistent_term.get(@runtime)

  def journeys, do: runtime().journeys

  def journey!(id) do
    Map.get(journeys(), id) || raise Problem.new(404, "not-found", "Journey not found", "No journey \"#{id}\"")
  end

  @doc "The definition an instance runs on: the loaded file if the version matches, else the stored copy."
  def definition_for(%{journey: id, version: version}) do
    rt = runtime()

    case Map.get(rt.journeys, id) do
      %{version: ^version} = j ->
        j

      _ ->
        case :ets.lookup(@pinned, {id, version}) do
          [{_, j}] ->
            j

          [] ->
            raw = Store.definition(id, version) || raise "definition #{id}@#{version} is missing from the database"

            case Journeys.compile(raw, rt.schemas, rt.catalog) do
              {:ok, j} ->
                :ets.insert(@pinned, {{id, version}, j})
                j

              {:error, errors} ->
                raise "stored definition #{id}@#{version} no longer validates: #{Enum.join(errors, "; ")}"
            end
        end
    end
  end

  ## Instances

  def start(journey_id, context, channel) do
    journey = journey!(journey_id)
    context = context || %{}

    unless is_map(context),
      do: raise(Problem.new(400, "bad-request", "Bad request", "The initial context must be a JSON object"))

    case Map.keys(context) -- journey.context_keys do
      [] ->
        :ok

      undeclared ->
        raise Problem.new(422, "invalid-context", "Invalid initial context",
                "Not declared in the journey's context: #{Enum.join(undeclared, ", ")}")
    end

    now = now()
    at = iso(now)
    initial = journey.states[journey.initial]

    instance =
      Map.merge(
        %{
          id: Base.encode16(:crypto.strong_rand_bytes(8), case: :lower),
          journey: journey.id,
          version: journey.version,
          state: journey.initial,
          context: context,
          etag: 1,
          final: initial.final,
          outcome: initial.outcome
        },
        timer_for(journey, journey.initial, now)
      )

    entry = %{event: "start", from: nil, to: instance.state, channel: channel, at: at}
    :ok = Store.insert(instance, entry)
    emit(journey, instance, entry)
    # A journey that has just started is active; one that is already finished needs no process.
    unless instance.final, do: {:ok, _} = Instance.started(instance)
    instance
  end

  # From the instance's process when it has one, else from the database.
  def get!(journey_id, id) do
    case Instance.lookup(id) || Store.get(id) do
      %{journey: ^journey_id} = instance -> instance
      _ -> raise Problem.new(404, "not-found", "Instance not found", "No instance \"#{id}\" of #{journey_id}")
    end
  end

  def history(journey_id, id) do
    get!(journey_id, id)
    Store.history(id)
  end

  @doc "Fires an event through the instance's process. Returns {:ok, instance} or {:precondition_failed, instance}."
  def fire(journey_id, id, event, body, opts) do
    journey!(journey_id)
    current = get!(journey_id, id)

    # A finished journey has no process; answer without starting one.
    if current.final, do: raise(finished(current))

    case Instance.call(id, {:fire, event, body, opts}) do
      {:error, %Problem{} = p} -> raise p
      other -> other
    end
  end

  ## Transition rules, run inside the instance's process

  def apply_event(instance, event, body, opts) do
    journey = definition_for(instance)
    state = journey.states[instance.state]
    tr = Map.get(state.on, event) || Map.get(journey.any_events, event)

    cond do
      instance.final ->
        {:error, finished(instance)}

      opts.if_match && not etag_matches?(opts.if_match, instance.etag) ->
        {:precondition_failed, instance}

      tr == nil ->
        {:error, Problem.new(409, "event-not-allowed", "Event not allowed", "\"#{event}\" is not allowed in \"#{instance.state}\"")}

      not is_map(body) ->
        {:error, Problem.new(400, "bad-request", "Bad request", "The event body must be a JSON object")}

      true ->
        with {:ok, candidate} <- apply_inputs(state, instance.context, body),
             :ok <- check_guard(tr, event, candidate),
             {:ok, target, context} <- run_invoke(tr, candidate) do
          commit(journey, instance, event, decide(journey, target, context), context, opts.channel)
        end
    end
  end

  defp apply_inputs(state, context, body) do
    inputs = Map.new(state.inputs, &{&1.bind, &1})

    {candidate, errors} =
      Enum.reduce(Enum.sort(body), {context, []}, fn {field, value}, {ctx, errors} ->
        case Map.get(inputs, field) do
          nil ->
            {ctx, [%{"field" => field, "message" => "is not a field of this step"} | errors]}

          input ->
            case check_input(input.type, value) do
              nil -> {Util.set_path(ctx, field, value), errors}
              message -> {ctx, [%{"field" => field, "message" => message} | errors]}
            end
        end
      end)

    errors =
      Enum.reduce(state.inputs, errors, fn input, errors ->
        if input.required and not Enum.any?(errors, &(&1["field"] == input.bind)) and
             Util.blank?(Util.get_path(candidate, input.bind)),
           do: [%{"field" => input.bind, "message" => "is required"} | errors],
           else: errors
      end)

    if errors == [],
      do: {:ok, candidate},
      else:
        {:error,
         Problem.new(422, "invalid-input", "Invalid input", "Some fields are not valid", %{"errors" => Enum.reverse(errors)})}
  end

  defp check_input("string", v), do: if(is_binary(v), do: nil, else: "must be a string")
  defp check_input("number", v), do: if(is_number(v), do: nil, else: "must be a number")
  defp check_input("array", v), do: if(is_list(v), do: nil, else: "must be an array")

  defp check_input("date", v) do
    valid =
      is_binary(v) and Regex.match?(~r/^\d{4}-\d{2}-\d{2}$/, v) and match?({:ok, _}, Date.from_iso8601(v))

    if valid, do: nil, else: "must be a date (YYYY-MM-DD)"
  end

  defp check_input(type, _v), do: "has unknown input type \"#{type}\""

  defp guard_passes?(%{guard: nil}, _ctx), do: true
  defp guard_passes?(%{guard: guard}, ctx), do: Handlers.guards()[guard].(ctx)

  defp check_guard(tr, event, ctx) do
    if guard_passes?(tr, ctx),
      do: :ok,
      else:
        {:error,
         Problem.new(422, "guard-failed", "Guard failed", "\"#{tr.guard}\" does not hold, so \"#{event}\" cannot happen",
           %{"guard" => tr.guard})}
  end

  defp run_invoke(%{invoke: nil} = tr, ctx), do: {:ok, tr.target, ctx}

  defp run_invoke(tr, ctx) do
    case call_service(Handlers.services()[tr.invoke], ctx, runtime().config.invoke_timeout_ms) do
      {:ok, result} when is_map(result) ->
        {:ok, tr.target, Util.deep_merge(ctx, result)}

      {:ok, _} ->
        {:ok, tr.target, ctx}

      {:error, reason} ->
        if tr.on_error,
          do: {:ok, tr.on_error, ctx},
          else: {:error, Problem.new(502, "invoke-failed", "Side effect failed", "#{tr.invoke}: #{reason}")}
    end
  end

  # Runs a side effect in its own process, which is killed if it has not answered within ms.
  defp call_service(service, ctx, ms) do
    task = Task.async(fn -> service.(ctx) end)

    case Task.yield(task, ms) || Task.shutdown(task, :brutal_kill) do
      {:ok, result} -> result
      nil -> {:error, "did not answer within #{ms} ms"}
    end
  end

  defp finished(instance),
    do: Problem.new(409, "journey-finished", "Journey finished", "The instance ended in \"#{instance.state}\"")

  @doc "Fires the instance's timer if it is due. Returns {:ok, instance} or :noop."
  def fire_timer(instance) do
    now = now()

    if instance.final or instance.timer_due == nil or instance.timer_due > now do
      :noop
    else
      journey = definition_for(instance)
      timer = Enum.find(journey.timers, &(&1.event == instance.timer_event))

      target = decide(journey, timer.target, instance.context)

      case commit(journey, instance, timer.event, target, instance.context, "system") do
        {:ok, updated} -> {:ok, updated}
        _ -> :noop
      end
    end
  end

  # From a decision state, follows "always" to the state the instance rests in. Validation rules out loops.
  defp decide(journey, target, context) do
    case journey.states[target].always do
      nil ->
        target

      always ->
        taken = Enum.find(always, &(&1.guard == nil or guard_passes?(&1, context)))
        decide(journey, taken.target, context)
    end
  end

  defp commit(journey, instance, event, target, context, channel) do
    now = now()
    at = iso(now)
    target_state = journey.states[target]

    updated =
      Map.merge(instance, %{
        state: target,
        context: context,
        etag: instance.etag + 1,
        final: target_state.final,
        outcome: target_state.outcome
      })
      |> Map.merge(timer_for(journey, target, now))

    entry = %{event: event, from: instance.state, to: target, channel: channel, at: at}

    if Store.update(updated, instance.etag, entry) do
      emit(journey, updated, entry)
      {:ok, updated}
    else
      {:precondition_failed, Store.get(instance.id)}
    end
  end

  defp timer_for(journey, state_name, now) do
    if journey.states[state_name].final or journey.timers == [] do
      %{timer_event: nil, timer_due: nil}
    else
      next = Enum.min_by(journey.timers, & &1.after)
      %{timer_event: next.event, timer_due: now + next.after}
    end
  end

  defp etag_matches?(header, etag) do
    header |> String.split(",") |> Enum.map(&String.trim/1) |> Enum.any?(&(&1 == "*" or &1 == "\"v#{etag}\""))
  end

  ## Representation

  def etag(instance), do: "\"v#{instance.etag}\""

  def representation(instance, locale, channel) do
    rt = runtime()
    journey = definition_for(instance)
    state = journey.states[instance.state]
    base = "/journeys/#{journey.id}/instances/#{instance.id}"

    actions =
      if state.final do
        %{}
      else
        has_inputs = state.inputs != []
        any = Map.drop(journey.any_events, Map.keys(state.on))

        for {event, tr} <- Map.merge(state.on, any),
            (tr.guard != nil and has_inputs) or guard_passes?(tr, instance.context),
            into: %{},
            do: {event, %{"method" => "POST", "href" => "#{base}/events/#{URI.encode(event, &URI.char_unreserved?/1)}"}}
      end

    opts = %{locale: locale, channel: channel, context: instance.context, default_locale: rt.config.default_locale}

    %{
      "journey" => journey.id,
      "version" => journey.version,
      "instance" => instance.id,
      "state" => instance.state,
      "view" => state.view && Copy.resolve_view(state.view, rt.catalog, rt.schemas, opts),
      "context" => instance.context,
      "actions" => actions,
      "links" => %{
        "self" => %{"href" => base},
        "journey" => %{"href" => "/journeys/#{journey.id}"},
        "history" => %{"href" => "#{base}/history"}
      }
    }
    |> then(&if(state.final, do: Map.put(&1, "outcome", state.outcome), else: &1))
  end

  ## Analytics

  defp emit(journey, instance, entry) do
    target = journey.states[entry.to]

    event = %{
      "name" => "#{journey.id}.#{entry.from || entry.to}.#{entry.event}",
      "journey" => journey.id,
      "journeyVersion" => journey.version,
      "instance" => instance.id,
      "event" => entry.event,
      "from" => entry.from,
      "to" => entry.to,
      "outcome" => if(target.final, do: target.outcome),
      "channel" => entry.channel,
      "at" => entry.at
    }

    JourneyAtlas.Analytics.write(JSON.encode!(event) <> "\n")
  end

  defp now, do: System.system_time(:millisecond)
  defp iso(ms), do: ms |> DateTime.from_unix!(:millisecond) |> DateTime.to_iso8601()
end
