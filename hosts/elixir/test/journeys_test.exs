defmodule JourneyAtlasHost.JourneysTest do
  use ExUnit.Case, async: true

  test "the repository journeys compile" do
    assert {:ok, journeys} =
             JourneyAtlas.compile(JourneyAtlasHost.engine_options(JourneyAtlasHost.Config.load()))

    j = journeys["J-014"]
    assert j.initial == "add-client"
    assert j.timers == [%{event: "timeout", after: 30 * 86_400_000, target: "abandoned", pauses_on_fallback: true}]
    # J-015's ten minutes follow the BankID order's own expiry, so a fallback step does not pause them.
    assert [%{pauses_on_fallback: false}] = journeys["J-015"].timers
    assert Enum.map(j.states["add-client"].inputs, & &1.bind) == ["client.name", "client.email"]
  end
end
