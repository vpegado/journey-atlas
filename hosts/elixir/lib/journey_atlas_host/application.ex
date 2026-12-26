defmodule JourneyAtlasHost.Application do
  @moduledoc false
  use Application
  alias JourneyAtlasHost.{Config, Sessions, Tokens}

  @impl true
  def start(_type, _args) do
    config = Config.load()
    options = JourneyAtlasHost.engine_options(config)

    # Validated first, so the errors print as a list rather than as a start failure.
    journeys =
      case JourneyAtlas.compile(options) do
        {:ok, journeys} ->
          journeys

        {:error, errors} ->
          IO.puts(:stderr, "Journey validation failed:\n  " <> Enum.join(errors, "\n  "))
          System.halt(1)
      end

    children = token_children(config) ++ [
      {JourneyAtlas,
       options ++
         [
           database_url: config.database_url,
           analytics: if(config.analytics_log == "-", do: :stdout, else: {:file, config.analytics_log}),
           coverage: fn -> JourneyAtlas.Files.read_ndjson(config.coverage_files) end,
           invoke_timeout_ms: config.invoke_timeout_ms,
           fallback_pause_max_ms: config.fallback_pause_max_ms,
           retention_poll_ms: config.retention_poll_ms,
           session_keep_ms: if(config.session_keep_ms > 0, do: config.session_keep_ms),
           inspector: config.inspector,
           timer_poll_ms: config.timer_poll_ms
         ] ++ session_options(config) ++ editor_options(config)},
      {Bandit, plug: {JourneyAtlasHost.Web, tokens: config.sessions == :tokens}, port: config.port, startup_log: false}
    ]

    with {:ok, pid} <-
           Supervisor.start_link(children,
             strategy: :one_for_one,
             name: JourneyAtlasHost.Supervisor
           ) do
      IO.puts(
        "journey-atlas elixir engine on :#{config.port} with #{journeys |> Map.keys() |> Enum.sort() |> Enum.join(", ")}"
      )

      {:ok, pid}
    end
  end

  defp token_children(%{sessions: :tokens} = config), do: [{Tokens, config}]
  defp token_children(_config), do: []

  # Who may reach an instance; see "Sessions and access" in engines/README.md. The dashboard is for
  # whoever may see how journeys work inside.
  defp session_options(%{sessions: :open}), do: [open: true]

  defp session_options(%{sessions: :gateway} = config),
    do: [identify: Sessions.signed_header(config.session_secret), health_access: fn _conn -> config.inspector end]

  defp session_options(%{sessions: :tokens} = config) do
    [
      identify: &Tokens.identify/1,
      health_access: fn _conn -> config.inspector end,
      on_sign_in: fn _conn, session -> [{"journey-token", Tokens.issue(session.id, session.signed_in_at)}] end
    ]
  end

  # The files as read, for the journey editor, which edits them, with paths from the repository root.
  defp editor_options(%{inspector: false}), do: []

  defp editor_options(config) do
    [
      journey_sources: JourneyAtlas.Files.read_journey_sources(config.journey_dirs, Config.root()),
      copy_sources: JourneyAtlas.Files.read_sources(config.copy_files, Config.root()),
      supported_apps:
        if(File.exists?(config.supported_apps),
          do: JourneyAtlasHost.ReleaseOrder.read_supported(config.supported_apps)
        )
    ]
  end
end
