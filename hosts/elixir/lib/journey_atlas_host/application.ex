defmodule JourneyAtlasHost.Application do
  @moduledoc false
  use Application
  alias JourneyAtlasHost.Config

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

    children = [
      {JourneyAtlas,
       options ++
         [
           database_url: config.database_url,
           analytics: if(config.analytics_log == "-", do: :stdout, else: {:file, config.analytics_log}),
           coverage: fn -> JourneyAtlas.Files.read_ndjson(config.coverage_files) end,
           invoke_timeout_ms: config.invoke_timeout_ms,
           fallback_pause_max_ms: config.fallback_pause_max_ms,
           inspector: config.inspector,
           identify: config.session_secret && JourneyAtlasHost.Sessions.signed_header(config.session_secret),
           timer_poll_ms: config.timer_poll_ms
         ] ++ editor_options(config)},
      {Bandit, plug: {JourneyAtlas.Plug, pass_through: false}, port: config.port, startup_log: false}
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
