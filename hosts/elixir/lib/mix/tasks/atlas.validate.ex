defmodule Mix.Tasks.Atlas.Validate do
  @shortdoc "Validates journeys, component schemas and copy without starting the engine"
  @moduledoc "Reads the same environment variables as the engine. Exits non-zero on any error."
  use Mix.Task

  @impl true
  def run(_args) do
    Mix.Task.run("compile")
    Mix.Task.run("loadpaths")

    config = JourneyAtlasHost.Config.load()
    options = JourneyAtlasHost.engine_options(config)

    case JourneyAtlas.compile(options) do
      {:ok, journeys} ->
        supported = JourneyAtlasHost.ReleaseOrder.read_supported(config.supported_apps)

        case JourneyAtlasHost.ReleaseOrder.check(options, supported) do
          [] -> :ok
          late -> Mix.raise("Release order failed:\n  " <> Enum.join(late, "\n  "))
        end

        ids = journeys |> Map.keys() |> Enum.sort()
        Mix.shell().info("#{length(ids)} journeys valid: #{Enum.join(ids, ", ")}")

      {:error, errors} ->
        Mix.raise("Journey validation failed:\n  " <> Enum.join(errors, "\n  "))
    end
  end
end
