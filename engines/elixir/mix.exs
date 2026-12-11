defmodule JourneyAtlas.MixProject do
  use Mix.Project

  def project do
    [
      app: :journey_atlas,
      # x-release-please-start-version
      version: "0.11.0",
      # x-release-please-end
      elixir: "~> 1.18",
      deps: deps(),
      description:
        "Journey Atlas runtime engine as a library: runs journeys with the host's design system, side effects and data providers",
      package: [licenses: ["MIT"], links: %{}, files: ~w(lib mix.exs README.md)],
      elixirc_paths: if(Mix.env() == :test, do: ["lib", "test/support"], else: ["lib"])
    ]
  end

  def application do
    [extra_applications: [:logger, :crypto]]
  end

  defp deps do
    [
      {:plug, "~> 1.20"},
      {:postgrex, "~> 0.23.0"}
    ]
  end
end
