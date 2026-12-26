defmodule JourneyAtlas.Engine do
  @moduledoc """
  The journey interpreter. Loading and validation, the transition rules, representations and
  analytics live here; `JourneyAtlas.Instance` runs one `gen_statem` per instance and calls
  `apply_event/4` and `fire_timer/1`, so events on one instance apply one at a time.
  """
  alias JourneyAtlas.{Copy, Instance, Journeys, Marks, Problem, Releases, Schemas, Store, Util}

  @runtime {__MODULE__, :runtime}
  @pinned :journey_atlas_pinned

  ## Loading

  @doc """
  Compiles the host's definitions: journeys, component schemas, copy and handlers. Returns
  {:ok, runtime} or {:error, errors}. See `JourneyAtlas.compile/2`.
  """
  def build(defs, opts \\ []) do
    {schemas, schema_errors} = Schemas.new(Keyword.get(defs, :components, []))
    {catalog, copy_errors} = Copy.new(Keyword.get(defs, :copy, []))

    registry = %{
      guards: Keyword.get(defs, :guards, %{}),
      services: Keyword.get(defs, :services, %{}),
      providers: Keyword.get(defs, :providers, %{})
    }

    {journeys, errors} = read(Keyword.get(defs, :journeys, []), "journey", {schemas, catalog, registry}, schema_errors ++ copy_errors)
    {candidates, errors} = read(Keyword.get(defs, :candidates, []), "candidate", {schemas, catalog, registry}, errors)

    links = fn j, all -> Journeys.then_errors(j, all) ++ Journeys.call_errors(j, all) end
    # Every version chooses its own, so each may lead to the candidates of others too.
    released = Map.merge(journeys, candidates)
    with_candidates = fn j -> for e <- links.(j, released) -- links.(j, journeys), do: "with the candidates, #{e}" end

    errors =
      errors ++
        for {_, j} <- Enum.sort(journeys),
            e <- Journeys.tier_errors(j) ++ Journeys.path_errors(j, journeys) ++ links.(j, journeys) ++ with_candidates.(j),
            do: "#{j.id}: #{e}"

    errors =
      errors ++
        for {_, c} <- Enum.sort(candidates),
            e <- Journeys.tier_errors(c) ++ Journeys.candidate_errors(c, journeys) ++ links.(c, journeys) ++ with_candidates.(c),
            do: "#{c.id} candidate: #{e}"

    options = %{
      default_locale: Keyword.get(opts, :default_locale, "en"),
      invoke_timeout_ms: Keyword.get(opts, :invoke_timeout_ms, 10_000),
      fallback_pause_max_ms: Keyword.get(opts, :fallback_pause_max_ms, 30 * 24 * 3600 * 1000),
      base_path: opts |> Keyword.get(:base_path, "") |> String.trim_trailing("/"),
      inspector: Keyword.get(opts, :inspector, false),
      coverage: Keyword.get(opts, :coverage, fn -> [] end),
      # See "Sessions and access" in engines/README.md.
      identify: Keyword.get(opts, :identify),
      access: Keyword.get(opts, :access) || (&own_instances/1),
      health_access: Keyword.get(opts, :health_access) || fn _conn -> false end,
      on_sign_in: Keyword.get(opts, :on_sign_in) || fn _conn, _session -> [] end,
      # For the journey editor; see "Authoring" in engines/README.md.
      components: Keyword.get(defs, :components, []),
      catalogs: Keyword.get(defs, :copy, []),
      journey_sources: Keyword.get(opts, :journey_sources, []),
      copy_sources: Keyword.get(opts, :copy_sources, []),
      supported_apps: Keyword.get(opts, :supported_apps)
    }

    if errors == [],
      do:
        {:ok,
         Map.merge(options, %{
           schemas: schemas,
           catalog: catalog,
           registry: registry,
           journeys: journeys,
           candidates: candidates
         })},
      else: {:error, errors}
  end

  # Compiles definitions, each with its source or not, to {by id, errors so far}.
  defp read(entries, what, {schemas, catalog, registry}, errors) do
    entries
    |> Enum.with_index()
    |> Enum.reduce({%{}, errors}, fn {entry, i}, {journeys, errors} ->
      {source, raw} =
        case entry do
          {source, raw} when is_binary(source) -> {source, raw}
          raw -> {"#{what} ##{i}", raw}
        end

      case Journeys.compile(raw, schemas, catalog, registry) do
        {:ok, j} ->
          dup = if Map.has_key?(journeys, j.id), do: ["#{source}: #{what} #{j.id} is defined twice"], else: []
          {Map.put(journeys, j.id, j), errors ++ dup}

        {:error, errs} ->
          {journeys, errors ++ Enum.map(errs, &"#{source}: #{&1}")}
      end
    end)
  end

  @doc "Makes the runtime the one this node serves."
  def install(runtime) do
    :persistent_term.put(@runtime, runtime)

    if :ets.whereis(@pinned) == :undefined,
      do: :ets.new(@pinned, [:named_table, :public, read_concurrency: true])

    :ok
  end

  @doc "Stores every journey version, so instances keep the version they started on."
  def save_definitions(runtime) do
    for j <- Map.values(runtime.journeys) ++ Map.values(runtime.candidates) do
      if Store.save_definition(j.id, j.version, JSON.encode!(j.raw)) do
        require Logger

        Logger.warning(
          "#{j.id} v#{j.version} changed without a version bump; running instances now use the new definition"
        )
      end
    end

    :ok
  end

  def runtime, do: :persistent_term.get(@runtime)

  def journeys, do: runtime().journeys

  @doc "The id of the journey an address names, by its id or its path; what it was given when neither matches."
  def journey_id_for(id_or_path) do
    journeys = journeys()

    cond do
      Map.has_key?(journeys, id_or_path) -> id_or_path
      found = Enum.find(Map.values(journeys), &(&1.path == id_or_path)) -> found.id
      true -> id_or_path
    end
  end

  def journey!(id) do
    Map.get(journeys(), id) || raise Problem.new(404, "not-found", "Journey not found", "No journey \"#{id}\"")
  end

  @doc "A version of a journey: its current one for nil. Raises 404 for one that was never loaded."
  def journey_version!(id, version) do
    current = journey!(id)

    cond do
      version in [nil, current.version] -> current
      loaded(%{journey: id, version: version}) || Store.definition(id, version) -> definition_for(%{journey: id, version: version})
      true -> raise Problem.new(404, "not-found", "Journey not found", "No version #{version} of #{id}")
    end
  end

  # The current version or the candidate, when it is that one.
  defp loaded(%{journey: id, version: version}) do
    rt = runtime()
    Enum.find([rt.journeys[id], rt.candidates[id]], &(&1 != nil and &1.version == version))
  end

  @doc "The definition an instance runs on: a loaded file if its version matches, else the stored copy."
  def definition_for(%{journey: id, version: version}) do
    rt = runtime()

    case loaded(%{journey: id, version: version}) do
      %{} = j ->
        j

      nil ->
        case :ets.lookup(@pinned, {id, version}) do
          [{_, j}] ->
            j

          [] ->
            raw = Store.definition(id, version) || raise "definition #{id}@#{version} is missing from the database"

            case Journeys.compile(raw, rt.schemas, rt.catalog, rt.registry) do
              {:ok, j} ->
                :ets.insert(@pinned, {{id, version}, j})
                j

              {:error, errors} ->
                raise "stored definition #{id}@#{version} no longer validates: #{Enum.join(errors, "; ")}"
            end
        end
    end
  end

  ## Gradual release

  @doc """
  The version of a journey a new instance starts on: its candidate for the share of keys it is
  released to, otherwise the current one. The key is the host's own, `:key`, or that of the instance
  that leads to this one, `:from`, or else the `:user`, or the `:session`. Without any of them it is
  left to chance.
  """
  def choose(journey_id, opts \\ []) do
    unless opts[:key] == nil or (is_binary(opts[:key]) and opts[:key] != ""), do: raise(ArgumentError, "a key is text, or nil")
    current = journey!(journey_id)

    case runtime().candidates[journey_id] do
      nil ->
        current

      candidate ->
        {share, key, user} = Store.choice(journey_id, candidate.version, opts[:from], opts[:session])
        by = opts[:key] || key || opts[:user] || user || opts[:session] || Base.encode16(:crypto.strong_rand_bytes(8))
        if Releases.takes_candidate?(journey_id, candidate.version, by, share), do: candidate, else: current
    end
  end

  @doc """
  Changes the share of new instances that start on a journey's candidate, at once and on every node:
  `release("J-014", share: 5, by: "kim", reason: "First try")`. The share is in percent, with at most
  two decimals, and 0 stops the candidate. Those already on it run on. Who changed it and why is
  kept. Returns the release, as `releases/0` does.
  """
  def release(journey_id, change) do
    share = Releases.stored_share(change[:share])

    for name <- [:by, :reason], not is_binary(change[name]) or String.trim(change[name]) == "",
        do: raise(ArgumentError, "a change to a share needs #{name}, as text")

    candidate = runtime().candidates[journey!(journey_id).id] || raise ArgumentError, "#{journey_id} has no candidate"
    :ok = Store.add_share(journey_id, candidate.version, share, change[:by], change[:reason], iso(now()))
    release_of(candidate)
  end

  @doc """
  The candidates loaded, by journey, with the share each has and how it came to it:
  `%{journey, current, candidate, share, changes: [%{share, by, reason, at}]}`, the latest change first.
  """
  def releases, do: for({_, candidate} <- Enum.sort(runtime().candidates), do: release_of(candidate))

  defp release_of(%{id: id, version: version}) do
    changes = for c <- Store.shares(id, version), do: %{c | share: Releases.percent(c.share)}
    share = if changes == [], do: 0, else: hd(changes).share
    %{journey: id, current: journey!(id).version, candidate: version, share: share, changes: changes}
  end

  ## Instances

  @doc """
  Starts an instance on a context the caller answers for: one from a client goes through
  `client_context!/2` first.

  Options: `:session`, the session it belongs to, which `open_session!/1` has stored; `:actor`,
  who its start is recorded as, by default that session; and `:key`, `:user` and `:from`, which
  `choose/2` takes, or `:chosen`, the version it chose.
  """
  def start(journey_id, context, channel, client \\ nil, opts \\ []) do
    session = Keyword.get(opts, :session)
    actor = Keyword.get(opts, :actor, session)
    journey = opts[:chosen] || choose(journey_id, opts)
    context = check_context!(journey, context, "initial context")

    {state_name, context} =
      case arrive(journey, journey.initial, context) do
        {:ok, state_name, context} -> {state_name, context}
        {:error, problem} -> raise problem
      end

    now = now()
    at = iso(now)
    initial = journey.states[state_name]

    instance =
      Map.merge(
        %{
          id: Base.encode16(:crypto.strong_rand_bytes(8), case: :lower),
          journey: journey.id,
          version: journey.version,
          state: state_name,
          context: context,
          etag: 1,
          final: initial.final,
          outcome: initial.outcome,
          caller: Keyword.get(opts, :caller),
          session: session
        },
        timer_for(journey, state_name, now)
      )

    entry = %{event: "start", from: nil, to: instance.state, channel: channel, client: client, actor: actor, at: at, at_ms: now}
    :ok = Store.insert(instance, entry, opts[:key], opts[:from])
    emit(journey, instance, entry)
    # A journey that has just started is active; one that is already finished needs no process.
    unless instance.final, do: {:ok, _} = Instance.started(instance)
    instance
  end

  # From the instance's process when it has one, else from the database.
  def get!(journey_id, id) do
    case Instance.lookup(id) || Store.get(id) do
      %{journey: ^journey_id} = instance -> instance
      _ -> raise no_instance(journey_id, id)
    end
  end

  # The answer for an instance that does not exist, and for one the caller may not see, so neither
  # tells the other apart.
  defp no_instance(journey_id, id),
    do: Problem.new(404, "not-found", "Instance not found", "No instance \"#{id}\" of #{journey_id}")

  @doc "The answer to a request whose session is missing, has ended or is someone else's."
  def no_session, do: Problem.new(401, "no-session", "No session", "The request has no valid session")

  ## Sessions and access

  @doc "The default access rule: an instance is for its own session, and for its user in any session."
  def own_instances(%{caller: caller, instance: instance}),
    do: instance.session == caller.session or (caller.user != nil and instance.user == caller.user)

  @doc """
  Stores a caller's session, if it is new, so instances can be started in it. Refuses one that has
  ended or belongs to another user with 401. The caller is `%{session: id, user: id | nil}`. Returns
  the session: `%{id, user, signed_in_at, level}`.
  """
  def open_session!(caller) do
    {session, _} = Store.access(caller.session, nil)
    recognise!(caller, session, true)
  end

  @doc """
  Signs a session in from the host's own code, as after a sign-in outside any journey. The host
  answers for having verified it. Refuses a session that has ended or has another user with 401.
  """
  def sign_in!(session, sign_in) do
    {:ok, user, level} = with {:error, reason} <- check_sign_in(sign_in), do: raise(ArgumentError, reason)
    now = now()

    if Store.change_session(%{id: session, user: user, sign_in: %{at: now, level: level}, ends: false, at: iso(now)}),
      do: :ok,
      else: raise(no_session())
  end

  @doc "Ends a session from the host's own code: its requests are refused, and its open change streams end."
  def sign_out(session) do
    Store.change_session(%{id: session, user: nil, sign_in: nil, ends: true, at: iso(now())})
    Store.announce_ended(session)
    :ok
  end

  defp check_sign_in(sign_in) do
    user = sign_in[:user]
    level = sign_in[:level]

    cond do
      not is_binary(user) or user == "" -> {:error, "signing in needs a user id"}
      level != nil and not is_binary(level) -> {:error, "a sign-in's level is text or nil"}
      true -> {:ok, user, level}
    end
  end

  # The session a history entry says acted, if it still can.
  defp session_of(actor) when actor in [nil, "system"], do: nil

  defp session_of(actor) do
    case Store.access(actor, nil) do
      {%{ended: false} = s, _} -> %{id: actor, user: s.user, signed_in_at: s.signed_in_at, level: s.level}
      _ -> nil
    end
  end

  @doc """
  Checks that a caller may `:read` an instance or `:fire` an event on it. Raises 401 when their
  session has ended or belongs to another user, and otherwise the same 404 for an instance they may
  not see as for one that does not exist. Read from the database on every request, since another
  process may have ended the session. `get!/2`, `fire/5` and `history/2` do not check: the plug
  calls this first, and a host that calls them itself answers for who it acts for. Returns the session.
  """
  def authorize!(caller, journey_id, id, action) do
    {session, instance} = Store.access(caller.session, id)
    known = recognise!(caller, session, false)

    with %{journey: ^journey_id} <- instance,
         true <- runtime().access.(%{action: action, caller: %{session: known.id, user: known.user}, instance: Map.put(instance, :id, id)}) do
      known
    else
      _ -> raise no_instance(journey_id, id)
    end
  end

  # The caller with the user their session has, which is kept once set. A session is stored when it
  # first starts an instance, so one that has only looked leaves nothing behind.
  defp recognise!(caller, stored, store) do
    user = Map.get(caller, :user)
    save = if stored, do: not stored.ended and stored.user == nil and user != nil, else: store
    session = if save, do: Store.save_session(caller.session, user, iso(now())), else: stored

    if session != nil and (session.ended or (user != nil and session.user != user)), do: raise(no_session())

    %{id: caller.session, user: user || (session && session.user), signed_in_at: session && session.signed_in_at, level: session && session.level}
  end

  def history(journey_id, id) do
    get!(journey_id, id)
    Store.history(id)
  end

  @doc """
  Fires an event through the instance's process. Returns {:ok, instance} or {:precondition_failed,
  instance}. `opts` has `:if_match`, `:channel`, `:client`, and `:session`, the one that acts, as
  `open_session!/1` and `authorize!/4` return it.
  """
  def fire(journey_id, id, event, body, opts) do
    with {:ok, instance, _session} <- step(journey_id, id, event, body, opts), do: {:ok, instance}
  end

  @doc """
  As `fire/5`, but returns {:ok, instance, session}, with the session that acted as the event left
  it, nil once it has ended: the one to draw the next step for.
  """
  def step(journey_id, id, event, body, opts) do
    journey!(journey_id)
    current = get!(journey_id, id)

    # A finished journey has no process; answer without starting one.
    if current.final, do: raise(finished(current))

    case Instance.call(id, {:fire, event, body, opts}) do
      {:error, %Problem{} = p} ->
        raise p

      # Its retention took it since it was read above.
      {:error, :not_found} ->
        raise no_instance(journey_id, id)

      {:ok, updated, session} ->
        settle_calls(updated)
        # A called journey that ended at once has already moved this instance on.
        {:ok, if(Map.get(updated, :call), do: get!(journey_id, id), else: updated), session}

      other ->
        other
    end
  end

  # The most callers one event moves on; the sweeper takes the rest.
  @max_returns 16

  @doc """
  After a saved transition: when the instance ended and was called, its caller goes on; when it
  called a journey that ended as it started, it goes on itself. That can end a caller that was
  called too, and so on. A caller that cannot go on now is tried again by the sweeper. Never call
  it from an instance's process: it calls the caller's.
  """
  def settle_calls(instance), do: settle_calls(instance, @max_returns)

  defp settle_calls(_instance, 0), do: :ok

  defp settle_calls(instance, left) do
    called = if call = Map.get(instance, :call), do: Store.get(call.id), else: instance

    with %{final: true, caller: %{id: id}} <- called do
      case Instance.call(id, {:return, called}) do
        {:ok, caller} ->
          settle_calls(caller, left - 1)

        {:error, reason} ->
          require Logger
          Logger.error("the caller of instance #{called.id} did not go on: #{if is_exception(reason), do: Exception.message(reason), else: inspect(reason)}")
          :ok

        :noop ->
          :ok
      end
    else
      _ -> :ok
    end
  catch
    kind, reason ->
      require Logger
      Logger.error("the caller of instance #{instance.id} did not go on: #{inspect({kind, reason})}")
      :ok
  end

  @doc """
  Moves a caller on by the outcome of the instance it called, inside its own process. :noop when it
  no longer waits for that one, as when its own timer has moved it.
  """
  def apply_return(instance, called) do
    if instance.final or get_in(instance, [:call, :id]) != called.id do
      :noop
    else
      journey = definition_for(instance)
      call = journey.states[instance.state].call
      taken = Map.get(call.on, called.outcome) || %{target: call.on_error, context: %{}}
      context = copy_paths(taken.context, called.context, instance.context)
      ended = List.last(Store.history(called.id))

      with {:ok, target, context} <- arrive(journey, decide(journey, taken.target, context, session_of(ended["actor"])), context) do
        commit(journey, instance, "return:#{called.outcome}", target, context, %{channel: ended["channel"], client: ended["client"], actor: ended["actor"]})
      end
    end
  end

  @doc "Moves a caller on to its call's onError, inside its own process, when the instance it waits for is gone."
  def leave_call(instance) do
    if instance.final or Map.get(instance, :call) == nil or Store.get(instance.call.id) != nil do
      :noop
    else
      journey = definition_for(instance)
      on_error = journey.states[instance.state].call.on_error
      commit(journey, instance, "return:removed", on_error, instance.context, %{channel: "system", client: nil, actor: "system"})
    end
  end

  ## Retention

  # The most instances of a journey deleted, or redacted, at once.
  @retention_batch 500

  @doc """
  Deletes or redacts the instances whose journeys' retention says it is time, a batch of each at a
  time so timers are not held up, and moves on the callers of those that were still running. True
  when there may be more to do now. Also removes sessions no instance belongs to, once nothing has
  happened to them for `session_keep_ms`, unless it is nil.
  """
  def retain(session_keep_ms \\ nil) do
    now = now()

    done =
      for journey <- Map.values(journeys()) ++ Map.values(runtime().candidates), journey.retention != nil, kind <- [:finished, :abandoned] do
        # A candidate's own rules apply to the instances on it, and the current version's to all others.
        candidate = runtime().candidates[journey.id]
        of = if candidate, do: {candidate.version, candidate.version == journey.version}, else: {nil, nil}
        rule = journey.retention[kind]
        before = iso(now - rule.after)
        abandoned = kind == :abandoned

        if rule.redact,
          do: journey.id |> Store.expired(abandoned, before, now, @retention_batch, of) |> Enum.count(&redact(&1, journey, now)),
          else: journey.id |> Store.remove(abandoned, before, now, @retention_batch, of) |> gone()
      end

    more = erase_due(now)
    Enum.each(Store.lost_calls(), &leave_lost_call/1)

    if session_keep_ms, do: Store.remove_sessions(iso(now - session_keep_ms), now - session_keep_ms)
    more or @retention_batch in done
  end

  @doc """
  Erases a person's data on request, given as `user: id`, by the user id of their sessions,
  `session: id` or `instance: id`: deletes their instances with their history, and every instance
  linked to them by `then` or `call`, and ends and forgets their sessions. A finished instance
  that its journey's `keepAtLeast` still protects stays as it is, and is deleted by the sweeper once
  that time has passed.

  Returns `%{erased: count, postponed: [%{journey, instance, until, reason}]}`, where `until` is nil
  when it is not known. Asking again is safe, and says what is still to come. Not for a side effect
  to call about its own instance.
  """
  def erase([{kind, id}] = target) when kind in [:user, :session, :instance] and is_binary(id) and id != "" do
    now = now()
    if kind != :instance, do: Store.request_session_erasure(target[:session], target[:user], iso(now))
    report = erase_linked([target], now, 0, %{})
    forget_sessions(now)
    Enum.each(Store.lost_calls(), &leave_lost_call/1)
    report
  end

  # Looks again after each round, for what was started or moved on in the meantime.
  defp erase_linked([], _now, erased, postponed), do: %{erased: erased, postponed: Map.values(postponed)}

  defp erase_linked([target | rest] = targets, now, erased, postponed) do
    case Enum.reject(Store.request_erasure(target, iso(now)), &is_map_key(postponed, &1.id)) do
      [] ->
        erase_linked(rest, now, erased, postponed)

      found ->
        done = found |> Enum.group_by(&{&1.journey, &1.version}) |> Map.values() |> Enum.map(&erase_group_or_keep(&1, now))
        linked = for d <- done, id <- d.linked, do: [instance: id]
        kept = for d <- done, k <- d.kept, into: postponed, do: {k.instance, k}
        erase_linked(targets ++ linked, now, erased + Enum.sum_by(done, & &1.erased), kept)
    end
  end

  defp erase_group_or_keep(group, now) do
    erase_group(group, now)
  rescue
    e ->
      log_not_erased(hd(group), e)
      kept = for i <- group, do: %{journey: i.journey, instance: i.id, until: nil, reason: "the journey could not be read"}
      %{erased: 0, linked: [], kept: kept}
  end

  # Instances of one journey and version: those that need not be kept any more go.
  defp erase_group(group, now) do
    keep = keep_of(hd(group))
    before = keep && iso(now - keep.ms)
    {due, kept} = Enum.split_with(group, &(keep == nil or not &1.finished or &1.updated_at < before))
    {gone, linked} = if due == [], do: {[], []}, else: Store.erase(Enum.map(due, & &1.id), before, iso(now))

    kept =
      for i <- kept do
        {:ok, last, _} = DateTime.from_iso8601(i.updated_at)
        %{journey: i.journey, instance: i.id, until: iso(DateTime.to_unix(last, :millisecond) + keep.ms), reason: keep.reason}
      end

    %{erased: gone(gone), linked: linked, kept: kept}
  end

  # As for the rest of retention, the journey as loaded now decides, a candidate for the instances on
  # it; one no longer loaded still does for its own.
  defp keep_of(i) do
    journey = loaded(i) || journeys()[i.journey] || definition_for(i)
    journey.retention && journey.retention.keep
  end

  # The erasures that were postponed, or cut short, and can be done now. True when there may be more.
  defp erase_due(now) do
    more =
      for of <- Store.erasure_journeys() do
        try do
          keep = keep_of(of)
          due = Store.due_erasures(of, keep && iso(now - keep.ms), @retention_batch)
          if due != [], do: erase_linked(for(id <- erase_group(due, now).linked, do: [instance: id]), now, 0, %{})
          length(due) == @retention_batch
        rescue
          e ->
            log_not_erased(of, e)
            false
        end
      end

    forget_sessions(now)
    true in more
  end

  defp forget_sessions(now), do: Enum.each(Store.forget_sessions(iso(now)), &Store.announce_ended/1)

  defp log_not_erased(of, e) do
    require Logger
    Logger.error("instances of #{of.journey}@#{of.version} were not erased: #{Exception.message(e)}")
  end

  # One caller that fails is tried again the next time, and does not keep the others waiting.
  defp leave_lost_call(id) do
    case Instance.call(id, :leave_call) do
      {:ok, caller} -> settle_calls(caller)
      _ -> :ok
    end
  catch
    kind, reason ->
      require Logger
      Logger.error("instance #{id} did not go on without the one it called: #{inspect({kind, reason})}")
  end

  # What the version the instance runs on marks goes, and what the current one does.
  defp redact(i, journey, now) do
    context = Marks.redacted(i.context, definition_for(i).marks ++ journey.marks)
    done = Store.redact(i.id, i.etag, context, iso(now))
    if done, do: gone([{i.id, i.etag}])
    done
  rescue
    e ->
      require Logger
      Logger.error("instance #{i.id} was not redacted: #{Exception.message(e)}")
      false
  end

  # Their processes, here or in other engines on the database, would go on answering for them. Open
  # streams hear of it as of any change, and find the instance gone. Returns how many there are.
  defp gone(instances) do
    for {id, etag} <- instances do
      Instance.forget(id)
      JourneyAtlas.Changes.announce(id, etag + 1)
    end

    Store.announce_removed(for {id, _} <- instances, do: id)
    length(instances)
  end

  ## Transition rules, run inside the instance's process

  def apply_event(instance, event, body, opts) do
    journey = definition_for(instance)
    state = journey.states[instance.state]
    # An instance waiting for a journey it called takes no events: that journey does.
    tr = if state.call == nil, do: Map.get(state.on, event) || Map.get(journey.any_events, event)
    session = Map.get(opts, :session)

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
        with {:ok, candidate} <- apply_inputs(state, tr, instance.context, body),
             :ok <- check_guard(tr, event, candidate, session),
             {:ok, target, context, change} <- run_invoke(tr, candidate, session),
             session = after_change(session, change),
             {:ok, target, context} <- arrive(journey, decide(journey, target, context, session), context),
             signed_in = if(change && change.sign_in && change.id == Map.get(instance, :session), do: change.user),
             who = %{channel: opts.channel, client: Map.get(opts, :client), actor: get_in(opts, [:session, :id]), user: signed_in},
             {:ok, updated} <- commit(journey, instance, event, target, context, who, change) do
          {:ok, updated, session}
        end
    end
  end

  # Inputs: only the current step's fields, of the right type, required ones non-empty unless the
  # transition says otherwise, as a way out of the step such as Back does.
  defp apply_inputs(state, tr, context, body) do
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
      Enum.reduce(if(tr.check_required, do: state.inputs, else: []), errors, fn input, errors ->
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

  # The session is the one that acts or reads; nil with sessions off, for a timer and in previews.
  defp guard_passes?(%{guard: nil}, _ctx, _session), do: true
  defp guard_passes?(%{guard: guard}, ctx, session), do: run_handler(runtime().registry.guards[guard], ctx, session)

  # A guard or side effect that does not need the session takes only the context.
  defp run_handler(fun, ctx, session) when is_function(fun, 2), do: fun.(ctx, session)
  defp run_handler(fun, ctx, _session), do: fun.(ctx)

  defp check_guard(tr, event, ctx, session) do
    if guard_passes?(tr, ctx, session),
      do: :ok,
      else:
        {:error,
         Problem.new(422, "guard-failed", "Guard failed", "\"#{tr.guard}\" does not hold, so \"#{event}\" cannot happen",
           %{"guard" => tr.guard})}
  end

  # Returns where to go, the context, and what the side effect did to the session, or nil.
  defp run_invoke(%{invoke: nil} = tr, ctx, _session), do: {:ok, tr.target, ctx, nil}

  defp run_invoke(tr, ctx, session) do
    service = runtime().registry.services[tr.invoke]

    call = fn ctx ->
      case run_handler(service, ctx, session) do
        {:ok, result, changes} -> with {:ok, change} <- session_change(session, changes), do: {:ok, {result, change}}
        {:ok, result} -> {:ok, {result, nil}}
        other -> other
      end
    end

    case call_service(call, ctx, runtime().invoke_timeout_ms) do
      {:ok, {result, change}} ->
        {:ok, tr.target, if(is_map(result), do: Util.deep_merge(ctx, result), else: ctx), change}

      {:error, reason} ->
        if tr.on_error,
          do: {:ok, tr.on_error, ctx, nil},
          else: {:error, Problem.new(502, "invoke-failed", "Side effect failed", "#{tr.invoke}: #{reason}")}
    end
  end

  # What a side effect asked for with `sign_in: %{user: id, level: text}` and `sign_out: true`, to save
  # with the step.
  defp session_change(nil, _changes), do: {:error, "there is no session to sign in or out"}

  defp session_change(session, changes) do
    now = now()
    change = %{id: session.id, user: session.user, sign_in: nil, ends: changes[:sign_out] == true, at: iso(now)}

    with %{} = sign_in <- changes[:sign_in],
         {:ok, user, level} <- check_sign_in(sign_in) do
      if session.user in [nil, user],
        do: {:ok, %{change | user: user, sign_in: %{at: now, level: level}}},
        else: {:error, "the session has another user"}
    else
      nil -> {:ok, change}
      {:error, reason} -> {:error, reason}
      _ -> {:error, "sign_in must be a map with a user"}
    end
  end

  defp after_change(session, nil), do: session
  defp after_change(_session, %{ends: true}), do: nil
  defp after_change(session, %{sign_in: nil}), do: session
  defp after_change(session, change), do: %{session | user: change.user, signed_in_at: change.sign_in.at, level: change.sign_in.level}

  # Runs a side effect or a provider in its own process, which is killed if it has not answered
  # within ms. One that raises has failed too.
  defp call_service(service, ctx, ms) do
    task =
      Task.async(fn ->
        try do
          service.(ctx)
        rescue
          e -> {:error, Exception.message(e)}
        end
      end)

    case Task.yield(task, ms) || Task.shutdown(task, :brutal_kill) do
      {:ok, {:ok, _} = result} ->
        result

      {:ok, {:error, reason}} ->
        {:error, if(is_binary(reason), do: reason, else: inspect(reason))}

      {:ok, other} ->
        {:error, "returned #{inspect(other)}, not {:ok, map} or {:error, reason}"}

      nil ->
        {:error, "did not answer within #{ms} ms"}
    end
  end

  # Runs the providers of the state the instance comes to rest in, in order, each on the context
  # the previous ones left. If one fails, the instance goes to the state's onLoadError instead,
  # with none of what the providers returned; without one, the transition fails.
  defp arrive(journey, name, context) do
    state = journey.states[name]
    rt = runtime()

    Enum.reduce_while(state.load, {:ok, name, context}, fn provider, {:ok, _, loaded} ->
      case call_service(rt.registry.providers[provider], loaded, rt.invoke_timeout_ms) do
        {:ok, result} when is_map(result) ->
          {:cont, {:ok, name, Util.deep_merge(loaded, result)}}

        {:ok, _} ->
          {:cont, {:ok, name, loaded}}

        {:error, reason} ->
          if state.on_load_error,
            do: {:halt, {:ok, state.on_load_error, context}},
            else:
              {:halt,
               {:error,
                Problem.new(
                  502,
                  "invoke-failed",
                  "Data provider failed",
                  "#{provider}: #{reason}"
                )}}
      end
    end)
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

      # A timer whose providers fail stays due, and is tried again at the next sweep.
      with {:ok, target, context} <-
             arrive(journey, decide(journey, timer.target, instance.context, nil), instance.context),
           {:ok, updated} <- commit(journey, instance, timer.event, target, context, %{channel: "system", client: nil, actor: "system"}) do
        {:ok, updated}
      else
        {:error, %Problem{} = p} ->
          require Logger
          Logger.error("the timer of instance #{instance.id} did not fire: #{p.detail}")
          :noop

        _ ->
          :noop
      end
    end
  end

  # From a decision state, follows "always" to the state the instance rests in. Validation rules out loops.
  defp decide(journey, target, context, session) do
    case journey.states[target].always do
      nil ->
        target

      always ->
        taken = Enum.find(always, &(&1.guard == nil or guard_passes?(&1, context, session)))
        decide(journey, taken.target, context, session)
    end
  end

  # who: the channel, client and actor the transition is recorded with, and the user it signs in, if any. change: what to save about the
  # session with it, or nil.
  defp commit(journey, instance, event, target, context, who, change \\ nil) do
    now = now()
    at = iso(now)
    target_state = journey.states[target]
    call = target_state.call && start_call(journey, instance, target_state.call, context, who)
    target = if target_state.call && call == nil, do: target_state.call.on_error, else: target
    target_state = journey.states[target]

    # An instance that was called goes back to its caller instead of on.
    next =
      if target_state.then && Map.get(instance, :caller) == nil,
        do: start_next(journey, instance, target_state.then, context, who),
        else: Map.get(instance, :next)

    updated =
      Map.merge(instance, %{
        state: target,
        context: context,
        etag: instance.etag + 1,
        final: target_state.final,
        outcome: target_state.outcome,
        next: next,
        call: call
      })
      |> Map.merge(timer_for(journey, target, now))

    entry = %{event: event, from: instance.state, to: target, channel: who.channel, client: who.client, actor: who.actor, at: at, at_ms: now}

    case Store.update(updated, instance.etag, entry, change) do
      true ->
        if change && change.ends, do: Store.announce_ended(change.id)
        emit(journey, updated, entry)
        {:ok, updated}

      false ->
        case Store.get(instance.id) do
          # It was erased, or its retention took it, since it was read. What this step started goes too.
          nil ->
            for %{id: id} <- [call, next != Map.get(instance, :next) && next], do: erase(instance: id)
            {:error, no_instance(instance.journey, instance.id)}

          current -> {:precondition_failed, current}
        end

      :session_taken ->
        {:error, no_session()}
    end
  end

  # Starts the journey a final state goes on to, with its initial context taken from this one's,
  # before the transition that ends here is saved. When it cannot start, the instance still ends,
  # without a next one, and the reason is logged.
  defp start_next(journey, from, then, context, who) do
    next =
      start(then.journey, copy_paths(then.context, context, %{}), who.channel, who.client,
        session: Map.get(from, :session),
        actor: who.actor,
        user: Map.get(who, :user),
        from: from.id
      )

    %{journey: next.journey, id: next.id}
  rescue
    e ->
      require Logger
      Logger.error("#{journey.id} could not go on to #{then.journey}: #{Exception.message(e)}")
      nil
  end

  # Starts the journey a call state calls, before the caller's transition is saved, as start_next
  # does; nil when it cannot start.
  defp start_call(journey, caller, call, context, who) do
    called =
      start(call.journey, copy_paths(call.context, context, %{}), who.channel, who.client,
        caller: %{journey: caller.journey, id: caller.id},
        session: Map.get(caller, :session),
        actor: who.actor,
        user: Map.get(who, :user),
        from: caller.id
      )

    %{journey: called.journey, id: called.id}
  rescue
    e ->
      require Logger
      Logger.error("#{journey.id} could not call #{call.journey}: #{Exception.message(e)}")
      nil
  end

  # Copies the values at paths of one context to paths of another, to => from, leaving out those with none.
  defp copy_paths(mapping, from, into) do
    Enum.reduce(Enum.sort(mapping), into, fn {to, path}, acc ->
      case Util.get_path(from, path) do
        nil -> acc
        value -> Util.set_path(acc, to, value)
      end
    end)
  end

  defp timer_for(journey, state_name, now) do
    if journey.states[state_name].final or journey.timers == [] do
      %{timer_event: nil, timer_due: nil, timer_left: nil, fallback_since: nil}
    else
      next = Enum.min_by(journey.timers, & &1.after)
      %{timer_event: next.event, timer_due: now + next.after, timer_left: nil, fallback_since: nil}
    end
  end

  defp etag_matches?(header, etag) do
    header |> String.split(",") |> Enum.map(&String.trim/1) |> Enum.any?(&(&1 == "*" or &1 == "\"v#{etag}\""))
  end

  # A context sent to the engine: a JSON object with only the top-level keys the journey declares.
  defp check_context!(journey, context, what) do
    context = context || %{}

    unless is_map(context),
      do: raise(Problem.new(400, "bad-request", "Bad request", "The #{what} must be a JSON object"))

    case Map.keys(context) -- journey.context_keys do
      [] ->
        context

      undeclared ->
        raise Problem.new(422, "invalid-context", "Invalid #{what}",
                "Not declared in the journey's context: #{Enum.join(undeclared, ", ")}")
    end
  end

  @doc """
  The initial context a client sent, checked: only what the journey's `startContext` lists. Values
  from the host, and from the journeys that go on to this one or call it, go straight to `start/5`.
  """
  def client_context!(journey, body) do
    context = check_context!(journey, body, "initial context")

    case not_allowed(context, journey.start_context, "") do
      [] ->
        context

      refused ->
        raise Problem.new(422, "invalid-context", "Invalid initial context", "A client may not set: #{Enum.join(refused, ", ")}")
    end
  end

  # The paths in a context that are neither in `allowed` nor inside a path that is.
  defp not_allowed(context, allowed, at) do
    Enum.flat_map(context, fn {key, value} ->
      inside = for [^key | rest] <- allowed, do: rest

      cond do
        [] in inside -> []
        inside != [] and is_map(value) -> not_allowed(value, inside, "#{at}#{key}.")
        true -> ["#{at}#{key}"]
      end
    end)
  end

  ## Representation

  def etag(instance), do: "\"v#{instance.etag}\""

  # A step's view fitted to the app's component versions, when it said which it has, with its copy
  # resolved; or, when the app still lacks a component after fitting, a fallback in its place.
  defp draw_step(nil, _rt, _opts, _components), do: %{"view" => nil}
  defp draw_step(view, rt, opts, nil), do: %{"view" => Copy.resolve_view(view, rt.catalog, rt.schemas, opts)}

  defp draw_step(view, rt, opts, components) do
    fitted = Schemas.fit(view, rt.schemas, components)

    case Schemas.missing(fitted, rt.schemas, components) do
      [] -> %{"view" => Copy.resolve_view(fitted, rt.catalog, rt.schemas, opts)}
      lacking -> %{"view" => nil, "fallback" => %{"reason" => "update", "components" => lacking}}
    end
  end

  @doc """
  Settles an instance just answered with or without a fallback step, through its process so its
  copy stays current. Only the fallback and timer columns change: not the version, context or
  history.

  A step that becomes a fallback is marked from now, counted, and recorded as one analytics event,
  and its timer pauses, so updating the app does not abandon the journey. A pause lasts at most
  `:fallback_pause_max_ms`: the paused deadline is that much later than the running one, so the
  sweeper fires it then. A timer with pausesOnFallback false is left running. A step answered
  without a fallback again ends it: its time is added up for health, and the timer resumes with the
  time it had left. Another fallback answer while it is one changes nothing.
  """
  def settle_fallback(%{final: true}, _fallback, _channel, _client), do: :ok

  def settle_fallback(instance, fallback, channel, client) do
    now = System.system_time(:millisecond)
    since = Map.get(instance, :fallback_since)
    left = Map.get(instance, :timer_left)

    cond do
      fallback != nil and since == nil ->
        journey = definition_for(instance)
        timer = Enum.find(journey.timers, &(&1.event == instance.timer_event))

        pause =
          if timer && timer.pauses_on_fallback && instance.timer_due != nil && left == nil do
            left = max(0, instance.timer_due - now)
            {now + runtime().fallback_pause_max_ms + left, left}
          end

        if Instance.call(instance.id, {:start_fallback, instance.etag, now, pause}) == :started do
          JourneyAtlas.Analytics.write(%{
            "name" => "#{journey.id}.#{instance.state}.fallback",
            "journey" => journey.id,
            "journeyVersion" => journey.version,
            "instance" => instance.id,
            "event" => "fallback",
            "state" => instance.state,
            "components" => fallback["components"],
            "channel" => channel,
            "client" => client,
            "at" => iso(now)
          })
        end

      fallback == nil and (since != nil or left != nil) ->
        due = if left != nil and instance.timer_due != nil, do: min(instance.timer_due, now + left)
        Instance.call(instance.id, {:end_fallback, instance.etag, now, due})

      true ->
        :ok
    end

    :ok
  end

  @doc "The step as sent to an app. `session` is the one that reads it, which guards see."
  def representation(instance, locale, channel, components \\ nil, session \\ nil) do
    rt = runtime()
    journey = definition_for(instance)
    state = journey.states[instance.state]
    base = "#{rt.base_path}/journeys/#{journey.id}/instances/#{instance.id}"

    actions =
      if state.final or state.call != nil do
        %{}
      else
        has_inputs = state.inputs != []
        any = Map.drop(journey.any_events, Map.keys(state.on))

        for {event, tr} <- Map.merge(state.on, any),
            (tr.guard != nil and has_inputs) or guard_passes?(tr, instance.context, session),
            into: %{},
            do: {event, %{"method" => "POST", "href" => "#{base}/events/#{URI.encode(event, &URI.char_unreserved?/1)}"}}
      end

    opts = %{
      locale: locale,
      channel: channel,
      context: instance.context,
      default_locale: rt.default_locale
    }

    %{
      "journey" => journey.id,
      "version" => journey.version,
      # The path of the journey as loaded now, which is where addresses find it.
      "path" => (Map.get(rt.journeys, journey.id) || journey).path,
      "instance" => instance.id,
      "state" => instance.state,
      "stage" => Map.get(journey.stage_of, instance.state),
      "title" => state.title && Copy.text(rt.catalog, state.title, opts),
      "context" => Marks.withhold(instance.context, journey.withheld[state.name]),
      "actions" => actions,
      "links" => %{
        "self" => %{"href" => base},
        "journey" => %{"href" => journey_href(rt, journey)},
        "history" => %{"href" => "#{base}/history"}
      }
      |> Map.merge(link(rt, "next", Map.get(instance, :next)))
      |> Map.merge(link(rt, "call", Map.get(instance, :call)))
      |> Map.merge(link(rt, "return", if(instance.final, do: Map.get(instance, :caller))))
    }
    |> Map.merge(draw_step(state.view, rt, opts, components))
    # A step the app cannot draw offers no actions, so nothing is sent from a step nobody saw. It
    # shows nothing either, so it leaves out every sensitive value.
    |> then(fn rep ->
      if Map.has_key?(rep, "fallback"),
        do: %{rep | "actions" => %{}, "context" => Marks.withhold(instance.context, Marks.withheld_by(journey.marks, nil, []))},
        else: rep
    end)
    |> then(&if(state.final, do: Map.put(&1, "outcome", state.outcome), else: &1))
  end

  ## Inspector

  @doc """
  The journey file as loaded, for the definition endpoint: every transition, in `on`, `always` and
  `anyState`, in object form. See "Inspector" in engines/README.md.
  """
  def definition(journey) do
    as_transition = fn
      t when is_binary(t) -> %{"target" => t}
      t -> t
    end

    raw = journey.raw
    machine = raw["machine"]

    states =
      Map.new(machine["states"], fn {name, s} ->
        s = if is_map(s["on"]), do: Map.put(s, "on", Map.new(s["on"], fn {e, t} -> {e, as_transition.(t)} end)), else: s
        s = if is_list(s["always"]), do: Map.put(s, "always", Enum.map(s["always"], as_transition)), else: s

        s =
          if is_map(s["call"]) and is_map(s["call"]["on"]),
            do: put_in(s, ["call", "on"], Map.new(s["call"]["on"], fn {o, t} -> {o, as_transition.(t)} end)),
            else: s

        {name, s}
      end)

    machine = Map.put(machine, "states", states)

    machine =
      if is_map(machine["anyState"]),
        do: Map.put(machine, "anyState", Map.new(machine["anyState"], fn {e, t} -> {e, as_transition.(t)} end)),
        else: machine

    Map.put(raw, "machine", machine)
  end

  @doc """
  A state of a version of a journey, drawn on the given context without an instance: nothing
  is saved, and no side effect, provider or timer runs. Guards do run, on that context.
  """
  def preview(journey, state_name, context, locale, channel, components \\ nil) do
    preview = preview_journey(journey, runtime().catalog, state_name, context, locale, channel, components)

    if journey.version == journey!(journey.id).version,
      do: preview,
      else: Map.update!(preview, "links", &Map.new(&1, fn {rel, l} -> {rel, %{"href" => "#{l["href"]}?version=#{journey.version}"}} end))
  end

  @doc "A preview of a state of any compiled journey, such as a draft, with its copy catalog."
  def preview_journey(journey, catalog, state_name, context, locale, channel, components \\ nil) do
    rt = Map.put(runtime(), :catalog, catalog)

    state =
      journey.states[state_name] ||
        raise Problem.new(404, "not-found", "State not found", "No state \"#{state_name}\" in #{journey.id}")

    context = check_context!(journey, context, "context")
    passes = fn tr -> %{"target" => tr.target, "guard" => tr.guard, "passes" => guard_holds?(tr, context)} end

    actions =
      if state.final or state.always != nil or state.call != nil do
        %{}
      else
        any = Map.drop(journey.any_events, Map.keys(state.on))
        Map.new(Map.merge(state.on, any), fn {event, tr} -> {event, passes.(tr)} end)
      end

    opts = %{locale: locale, channel: channel, context: context, default_locale: rt.default_locale}
    href = "#{rt.base_path}/journeys/#{journey.id}"

    %{
      "journey" => journey.id,
      "version" => journey.version,
      "state" => state.name,
      "title" => state.title && Copy.text(rt.catalog, state.title, opts),
      "context" => context,
      "actions" => actions,
      "links" => %{"journey" => %{"href" => href}, "definition" => %{"href" => "#{href}/definition"}}
    }
    |> Map.merge(draw_step(state.view, rt, opts, components))
    |> then(&if(state.final, do: Map.put(&1, "outcome", state.outcome), else: &1))
    |> then(fn p ->
      if state.always,
        do: Map.merge(p, %{"always" => Enum.map(state.always, passes), "next" => preview_decide(journey, state.name, context)}),
        else: p
    end)
  end

  # A guard that fails with an error does not hold. Only previews ask, on a context someone wrote.
  defp guard_holds?(%{guard: nil}, _ctx), do: true

  defp guard_holds?(tr, ctx) do
    guard_passes?(tr, ctx, nil) == true
  rescue
    _ -> false
  end

  defp preview_decide(journey, name, context) do
    case journey.states[name].always do
      nil -> name
      always -> preview_decide(journey, Enum.find(always, &guard_holds?(&1, context)).target, context)
    end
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
      "client" => entry.client,
      "at" => entry.at
    }

    JourneyAtlas.Analytics.write(event)
  end

  defp now, do: System.system_time(:millisecond)
  defp iso(ms), do: ms |> DateTime.from_unix!(:millisecond) |> DateTime.to_iso8601()

  @doc "The file a loaded journey was read from, as %{\"path\", \"text\"}, or nil when the host gave none."
  def source(id) do
    rt = runtime()

    Enum.find(rt.journey_sources, fn %{"text" => text} ->
      case JSON.decode(text) do
        {:ok, %{"id" => ^id}} -> Map.has_key?(rt.journeys, id)
        _ -> false
      end
    end)
  end

  @doc "Everything a draft may use: see \"Authoring\" in engines/README.md."
  def authoring_options do
    rt = runtime()

    refs =
      for j <- Map.values(rt.journeys),
          {_key, %{"$ref" => ref}} <- Map.get(j.raw, "context", %{}),
          is_binary(ref),
          uniq: true,
          do: ref

    %{
      "components" => rt.components,
      "guards" => rt.registry.guards |> Map.keys() |> Enum.sort(),
      "services" => rt.registry.services |> Map.keys() |> Enum.sort(),
      "providers" => rt.registry.providers |> Map.keys() |> Enum.sort(),
      "contextRefs" => Enum.sort(refs),
      "supported" => rt.supported_apps
    }
  end

  @doc """
  A draft journey compiled as at startup, against the loaded schemas and handlers, with the loaded
  copy and the draft's copy entries over it: {:ok, journey, catalog} or {:error, errors}.
  """
  def compile_draft(raw, copy) do
    rt = runtime()
    {catalog, copy_errors} = Copy.new(rt.catalogs ++ if(copy == nil, do: [], else: [copy]))

    # A draft may go on to a loaded journey, or to itself, and its path must not be another journey's.
    then_errors = fn journey ->
      journeys = Map.put(journeys(), journey.id, journey)
      Journeys.tier_errors(journey) ++ Journeys.path_errors(journey, journeys) ++ Journeys.then_errors(journey, journeys) ++ Journeys.call_errors(journey, journeys)
    end

    case {copy_errors, Journeys.compile(raw, rt.schemas, catalog, rt.registry)} do
      {[], {:ok, journey}} -> if then_errors.(journey) == [], do: {:ok, journey, catalog}, else: {:error, then_errors.(journey)}
      {errors, {:ok, journey}} -> {:error, errors ++ then_errors.(journey)}
      {errors, {:error, more}} -> {:error, errors ++ more}
    end
  end

  # Names the version when it is not the current one, whose stages and states may be others.
  defp journey_href(rt, %{id: id, version: version}) do
    current = rt.journeys[id]
    "#{rt.base_path}/journeys/#{id}" <> if(current && current.version != version, do: "?version=#{version}", else: "")
  end

  defp link(_rt, _name, nil), do: %{}
  defp link(rt, name, ref), do: %{name => %{"href" => "#{rt.base_path}/journeys/#{ref.journey}/instances/#{ref.id}"}}
end
