defmodule JourneyAtlasHost.ReleaseOrder do
  @moduledoc """
  Release order: a journey step that the oldest supported app would get as a fallback, even with
  every downgrade, fails validation unless supported.json accepts it. See "Release order" in
  docs/design/Component versions.md; every host in this repository checks the same.
  """

  def read_supported(path), do: path |> File.read!() |> JSON.decode!()

  @doc "One error per step and platform the oldest supported app cannot draw, unless accepted."
  def check(engine_options, supported) do
    accepted = Map.get(supported, "accepted") || %{}

    for {platform, app} <- Enum.sort(supported["platforms"]),
        {:ok, steps} = JourneyAtlas.unreachable(engine_options, platform, app["components"]),
        step <- steps,
        not Map.has_key?(accepted, "#{step.journey}.#{step.state}") do
      "#{step.journey}#{if step.candidate, do: " candidate"} #{step.state} on #{platform}: the oldest supported app (#{app["oldest"]}) cannot draw " <>
        "#{Enum.join(step.components, ", ")}, even with a downgrade; wait for the apps, or accept the fallback in supported.json"
    end
  end
end
