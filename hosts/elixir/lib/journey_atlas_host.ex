defmodule JourneyAtlasHost do
  @moduledoc """
  This repository's Elixir host: the engine library with the journeys, design system, copy and
  handlers in this repository, served by Bandit.
  """
  alias JourneyAtlasHost.Handlers

  @doc "Everything the engine checks journeys against, from this repository's files."
  def engine_options(config) do
    [
      journeys: JourneyAtlas.Files.read_journey_dirs(config.journey_dirs),
      candidates: JourneyAtlas.Files.read_journey_dirs(config.candidate_dirs),
      components: JourneyAtlas.Files.read_json_dir(config.schema_dir),
      copy: JourneyAtlas.Files.read_copy_files(config.copy_files),
      guards: Handlers.guards(),
      services: Handlers.services(),
      providers: Handlers.providers(),
      default_locale: config.default_locale
    ]
  end
end
