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

    if config.analytics_log != "-", do: File.mkdir_p!(Path.dirname(config.analytics_log))

    # The store starts first, so journeys are installed before the API takes requests.
    rest = [
      {Registry, keys: :unique, name: JourneyAtlas.InstanceRegistry},
      {DynamicSupervisor, name: JourneyAtlas.InstanceSupervisor, strategy: :one_for_one},
      {JourneyAtlas.Timers, config.timer_poll_ms},
      {Bandit, plug: JourneyAtlas.Router, port: config.port, startup_log: false}
    ]

    with {:ok, pid} <-
           Supervisor.start_link([{JourneyAtlas.Store, config.database}], strategy: :one_for_one, name: JourneyAtlas.Supervisor),
         :ok <- Engine.install(runtime),
         :ok <- Enum.each(rest, &({:ok, _} = Supervisor.start_child(JourneyAtlas.Supervisor, &1))) do
      IO.puts("journey-atlas elixir engine on :#{config.port} with #{runtime.journeys |> Map.keys() |> Enum.join(", ")}")
      {:ok, pid}
    end
  end
end
