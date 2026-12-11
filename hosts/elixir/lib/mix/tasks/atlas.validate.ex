defmodule Mix.Tasks.Atlas.Validate do
  @shortdoc "Validates journeys, component schemas and copy without starting the engine"
  @moduledoc "Reads the same environment variables as the engine. Exits non-zero on any error."
  use Mix.Task

  @impl true
  def run(_args) do
    Mix.Task.run("compile")
    Mix.Task.run("loadpaths")

    case JourneyAtlas.compile(JourneyAtlasHost.engine_options(JourneyAtlasHost.Config.load())) do
      {:ok, journeys} ->
        ids = journeys |> Map.keys() |> Enum.sort()
        Mix.shell().info("#{length(ids)} journeys valid: #{Enum.join(ids, ", ")}")

      {:error, errors} ->
        Mix.raise("Journey validation failed:\n  " <> Enum.join(errors, "\n  "))
    end
  end
end
