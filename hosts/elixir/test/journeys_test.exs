defmodule JourneyAtlasHost.JourneysTest do
  use ExUnit.Case, async: true

  test "the repository journeys compile" do
    assert {:ok, journeys} =
             JourneyAtlas.compile(JourneyAtlasHost.engine_options(JourneyAtlasHost.Config.load()))

    j = journeys["J-014"]
    assert j.initial == "add-client"
    assert j.timers == [%{event: "timeout", after: 30 * 86_400_000, target: "abandoned"}]
    assert Enum.map(j.states["add-client"].inputs, & &1.bind) == ["client.name", "client.email"]
  end
end
