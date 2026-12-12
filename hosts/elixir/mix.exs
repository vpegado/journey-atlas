defmodule JourneyAtlasHost.MixProject do
  use Mix.Project

  def project do
    [
      app: :journey_atlas_host,
      # x-release-please-start-version
      version: "0.14.0",
      # x-release-please-end
      elixir: "~> 1.18",
      start_permanent: Mix.env() == :prod,
      deps: deps(),
      aliases: [test: "test --no-start"]
    ]
  end

  def application do
    [extra_applications: [:logger, :crypto], mod: {JourneyAtlasHost.Application, []}]
  end

  defp deps do
    [
      {:journey_atlas, path: "../../engines/elixir"},
      {:bandit, "~> 1.15"}
    ]
  end
end
