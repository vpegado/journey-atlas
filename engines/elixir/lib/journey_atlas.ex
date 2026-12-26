defmodule JourneyAtlas do
  @moduledoc """
  The journey engine as a library. A host gives it its journeys, its design system's component
  schemas and copy, and its own guards, side effects and context data providers; adds it to its
  supervision tree; and mounts `JourneyAtlas.Plug` in its router. See the README.

      children = [
        {JourneyAtlas,
         journeys: JourneyAtlas.Files.read_journey_dirs(["priv/journeys"]),
         components: JourneyAtlas.Files.read_json_dir("priv/design-system/schemas"),
         copy: JourneyAtlas.Files.read_copy_files(["priv/copy.json"]),
         guards: MyApp.Journeys.guards(),
         services: MyApp.Journeys.services(),
         providers: MyApp.Journeys.providers(),
         database_url: System.fetch_env!("DATABASE_URL"),
         base_path: "/journeys-api",
         identify: &MyApp.Sessions.identify/1},
        {Bandit, plug: MyApp.Router}
      ]

  One engine runs per node: its processes and tables have fixed names.
  """
  use Supervisor
  alias JourneyAtlas.{Engine, Store}

  @definitions [:journeys, :candidates, :components, :copy, :guards, :services, :providers]

  @doc """
  Validates and compiles journeys against the host's definitions, without a database: use it in
  CI. Takes the definitions `start_link/1` takes, and `:default_locale`. Returns
  {:ok, journeys_by_id} or {:error, errors}.
  """
  def compile(opts) do
    {defs, opts} = Keyword.split(opts, @definitions)

    case Engine.build(defs, opts) do
      {:ok, runtime} -> {:ok, runtime.journeys}
      {:error, errors} -> {:error, errors}
    end
  end

  @doc """
  The steps an app with these components, such as `"Button@1"`, would get as a fallback, even with
  every downgrade: `{:ok, [%{journey, state, components, candidate}]}`, sorted by journey and state, where
  `candidate` says whether it is a step of the journey's candidate, or
  `{:error, errors}` when the definitions do not validate. Only journeys that list the channel are
  checked. Hosts use it to keep a journey from reaching apps that cannot draw it.
  """
  def unreachable(opts, channel, components) do
    {defs, opts} = Keyword.split(opts, @definitions)

    with {:ok, runtime} <- Engine.build(defs, opts) do
      app = JourneyAtlas.Schemas.parse_app_components(Enum.join(components, ",")) || %{}

      steps =
        for journey <- Enum.sort_by(Map.values(runtime.journeys) ++ Map.values(runtime.candidates), &{&1.id, &1.version}),
            channel in journey.channels,
            name <- journey.states |> Map.keys() |> Enum.sort(),
            view = journey.states[name].view,
            view != nil,
            lacking =
              JourneyAtlas.Schemas.missing(
                JourneyAtlas.Schemas.fit(view, runtime.schemas, app),
                runtime.schemas,
                app
              ),
            lacking != [],
            do: %{journey: journey.id, state: name, components: lacking, candidate: runtime.journeys[journey.id].version != journey.version}

      {:ok, steps}
    end
  end

  @doc """
  Validates the journeys, prepares the database and starts the engine. A journey that does not
  validate stops it from starting, with {:error, {:invalid_journeys, errors}}.

  Definitions:

    * `:journeys` - journey definitions as decoded JSON, or as `{source, definition}`, where
      source prefixes the definition's validation errors
    * `:candidates` - candidate versions of journeys above, at most one of each, given as they are.
      They are checked as strictly, and get no new instances until `JourneyAtlas.Engine.release/2`
      gives them a share. Default none
    * `:components` - the host design system's component schemas, as decoded JSON
    * `:copy` - copy catalogs, merged in order
    * `:guards` - `fn context -> boolean end`, by name, or `fn context, session -> boolean end`. The
      session is the one that acts or reads, `%{id, user, signed_in_at, level}`, or nil: with sessions
      off, for a timer and in previews
    * `:services` - side effects, by the names transitions use in `invoke`:
      `fn context -> {:ok, map_to_merge} | {:error, reason} end`, or with the session that acts as a
      second argument. One that has verified who someone is signs the session in by returning
      `{:ok, map_to_merge, sign_in: %{user: id, level: text}}`, and `sign_out: true` ends it
    * `:providers` - context data providers, by the names states use in `load`, that take
      the context and return as side effects do, without a session

  Options:

    * `:database_url` - required: Postgres, where instances live
    * `:base_path` - the path the journey API is served under. Default ""
    * `:default_locale` - default "en"
    * `:analytics` - nil, `:stdout`, `{:file, path}` or a function that takes each event. Default nil
    * `:coverage` - a function returning analytics events from test runs, for the health
      dashboard. Default none
    * `:inspector` - whether to serve `GET /journeys/:id/definition` and
      `POST /journeys/:id/states/:state/preview`, which show how journeys work inside. Default false
    * `:identify` - turns sessions on: `fn conn -> %{session: id, user: id | nil} | nil end`, who a
      request comes from, or nil without a valid session. A `:key` too, such as a device's id, decides
      which version of a journey they start on while a candidate is released gradually. See "Sessions and access" in
      engines/README.md. Required, unless `:open` is true
    * `:open` - in place of `:identify`, true lets anyone who can reach the API read and act on any
      instance, as for a demo, or behind something else that decides who may. There is no default: a
      host chooses
    * `:access` - with sessions on, who may read and act on an instance:
      `fn %{action: :read | :fire, caller: %{session, user}, instance: %{journey, id, session, user}} -> boolean end`.
      Default its own session, and its user in any session
    * `:health_access` - with sessions on, `fn conn -> boolean end`, whether a request may read the
      health dashboard. Default none may
    * `:on_sign_in` - with sessions on, `fn conn, session -> [{header, value}] end`, called once a
      step that signed its session in is saved, before it is answered. Returns headers to add to the
      answer, such as the token that replaces the session's old one. Default none
    * `:invoke_timeout_ms` - how long a side effect or a provider may run. Default 10 000
    * `:fallback_pause_max_ms` - the longest a fallback step pauses an instance's timer. Default 30 days
    * `:sweep_timers` - whether this node fires due timers and removes what is past its retention. Default true
    * `:timer_poll_ms` - default 1000
    * `:retention_poll_ms` - how often instances past their journey's retention are looked for. Default one hour
    * `:session_keep_ms` - how long a session is kept after it started, signed in or ended, whichever
      is last, once no instance belongs to it. Longer than a session can last, as one that is removed
      is forgotten. Default nil, for good
    * `:install` - whether to create the tables and store every journey version. Default true
  """
  def start_link(opts) do
    {defs, opts} = Keyword.split(opts, @definitions)

    if !opts[:identify] and opts[:open] != true,
      do:
        raise(
          ArgumentError,
          "choose who may reach an instance: pass :identify, which turns sessions on, or open: true to let anyone; " <>
            ~s(see "Sessions and access" in engines/README.md)
        )

    if opts[:identify] && opts[:open], do: raise(ArgumentError, "pass either :identify or open: true, not both")

    if !opts[:identify] and (opts[:access] || opts[:health_access] || opts[:on_sign_in]),
      do: raise(ArgumentError, ":access, :health_access and :on_sign_in need :identify, which turns sessions on")

    case Engine.build(defs, opts) do
      {:ok, runtime} -> Supervisor.start_link(__MODULE__, {runtime, opts}, name: __MODULE__)
      {:error, errors} -> {:error, {:invalid_journeys, errors}}
    end
  end

  @impl true
  def init({runtime, opts}) do
    url = Keyword.fetch!(opts, :database_url)
    :ok = Engine.install(runtime)

    # The store starts and creates its tables first, so journeys are stored before anything runs.
    children =
      [
        {Store, url},
        Keyword.get(opts, :install, true) && {JourneyAtlas.Installer, runtime},
        {JourneyAtlas.Analytics, Keyword.get(opts, :analytics)},
        {Registry, keys: :unique, name: JourneyAtlas.InstanceRegistry},
        {Registry,
         keys: :duplicate, name: JourneyAtlas.Changes, partitions: System.schedulers_online()},
        {JourneyAtlas.Changes.Listener, url},
        JourneyAtlas.Changes.Announcer,
        {DynamicSupervisor, name: JourneyAtlas.InstanceSupervisor, strategy: :one_for_one},
        Keyword.get(opts, :sweep_timers, true) &&
          {JourneyAtlas.Timers,
           %{
             poll_ms: Keyword.get(opts, :timer_poll_ms, 1000),
             retention_poll_ms: Keyword.get(opts, :retention_poll_ms, 3_600_000),
             session_keep_ms: Keyword.get(opts, :session_keep_ms)
           }}
      ]
      |> Enum.filter(& &1)

    Supervisor.init(children, strategy: :rest_for_one)
  end
end

defmodule JourneyAtlas.Installer do
  @moduledoc false
  alias JourneyAtlas.{Engine, Store}

  def child_spec(runtime),
    do: %{id: __MODULE__, start: {__MODULE__, :run, [runtime]}, restart: :transient}

  @doc "Creates the tables and stores every journey version, then has nothing left to do."
  def run(runtime) do
    :ok = Store.migrate()
    :ok = Engine.save_definitions(runtime)
    :ignore
  end
end
