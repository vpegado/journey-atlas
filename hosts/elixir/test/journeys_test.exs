defmodule JourneyAtlasHost.JourneysTest do
  use ExUnit.Case, async: true

  test "the repository journeys compile" do
    assert {:ok, journeys} =
             JourneyAtlas.compile(JourneyAtlasHost.engine_options(JourneyAtlasHost.Config.load()))

    j = journeys["J-014"]
    assert j.initial == "add-client"

    assert j.timers == [
             %{
               event: "timeout",
               after: 30 * 86_400_000,
               target: "abandoned",
               pauses_on_fallback: true
             }
           ]

    # J-015's ten minutes follow the BankID order's own expiry, so a fallback step does not pause them.
    assert [%{pauses_on_fallback: false}] = journeys["J-015"].timers
    assert Enum.map(j.states["add-client"].inputs, & &1.bind) == ["client.name", "client.email"]
  end

  test "the oldest supported apps can draw every step, and an older one would hold a journey back" do
    config = JourneyAtlasHost.Config.load()
    options = JourneyAtlasHost.engine_options(config)
    supported = JourneyAtlasHost.ReleaseOrder.read_supported(config.supported_apps)
    assert JourneyAtlasHost.ReleaseOrder.check(options, supported) == []

    # An app with no Form: every step with a form in a journey for that platform is held back; J-015 is web only.
    components =
      Enum.reject(supported["platforms"]["ios"]["components"], &String.starts_with?(&1, "Form@"))

    old = %{"platforms" => %{"ios" => %{"oldest" => "0.9.0", "components" => components}}}
    errors = JourneyAtlasHost.ReleaseOrder.check(options, old)
    assert errors != []

    assert Enum.all?(
             errors,
             &(Regex.match?(~r/^J-01[4679] /, &1) and
                 &1 =~ " on ios: the oldest supported app (0.9.0) cannot draw Form@3")
           )

    assert Enum.any?(errors, &String.starts_with?(&1, "J-014 add-client on ios"))
    # Accepting a step's fallback lets it through.
    accepted = Map.put(old, "accepted", %{"J-014.add-client" => "shown on the web until 1.2"})
    assert length(JourneyAtlasHost.ReleaseOrder.check(options, accepted)) == length(errors) - 1
  end
end
