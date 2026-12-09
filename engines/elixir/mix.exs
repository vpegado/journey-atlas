defmodule JourneyAtlas.MixProject do
  use Mix.Project

  def project do
    [
      app: :journey_atlas,
      version: "0.1.0",
      elixir: "~> 1.18",
      start_permanent: Mix.env() == :prod,
      deps: deps(),
      aliases: [test: "test --no-start"]
    ]
  end

  def application do
    [extra_applications: [:logger, :crypto], mod: {JourneyAtlas.Application, []}]
  end

  defp deps do
    [
      {:bandit, "~> 1.15"},
      {:plug, "~> 1.20"},
      {:exqlite, "~> 0.44.0"}
    ]
  end
end
