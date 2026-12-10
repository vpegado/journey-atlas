defmodule JourneyAtlas.Application do
  @moduledoc false
  use Application
  alias JourneyAtlas.{Config, Engine}

  @impl true
  def start(_type, _args) do
    config = Config.load()

    runtime =
      case Engine.load(config) do
        {:ok, runtime} ->
          runtime

        {:error, errors} ->
          IO.puts(:stderr, "Journey validation failed:\n  " <> Enum.join(errors, "\n  "))
          System.halt(1)
      end

    # The store starts and creates its tables first, so journeys are installed before the API takes requests.
    rest = [
      {JourneyAtlas.Analytics, config.analytics_log},
      {Registry, keys: :unique, name: JourneyAtlas.InstanceRegistry},
      {Registry, keys: :duplicate, name: JourneyAtlas.Changes, partitions: System.schedulers_online()},
      {JourneyAtlas.Changes.Listener, config.database_url},
      JourneyAtlas.Changes.Announcer,
      {DynamicSupervisor, name: JourneyAtlas.InstanceSupervisor, strategy: :one_for_one},
      {JourneyAtlas.Timers, config.timer_poll_ms},
      {Bandit, plug: JourneyAtlas.Router, port: config.port, startup_log: false}
    ]

    with {:ok, pid} <-
           Supervisor.start_link([{JourneyAtlas.Store, config.database_url}], strategy: :one_for_one, name: JourneyAtlas.Supervisor),
         :ok <- JourneyAtlas.Store.migrate(),
         :ok <- Engine.install(runtime),
         :ok <- Enum.each(rest, &({:ok, _} = Supervisor.start_child(JourneyAtlas.Supervisor, &1))) do
      IO.puts("journey-atlas elixir engine on :#{config.port} with #{runtime.journeys |> Map.keys() |> Enum.join(", ")}")
      {:ok, pid}
    end
  end
end
