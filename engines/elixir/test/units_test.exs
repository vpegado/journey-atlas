defmodule JourneyAtlas.UnitsTest do
  use ExUnit.Case, async: true
  alias JourneyAtlas.{Config, Copy, Engine, Icu, Util}

  defp fmt(text, args) do
    {:ok, nodes} = Icu.parse(text)
    Icu.format(nodes, args)
  end

  test "ICU subset" do
    msg = "{n, plural, =0 {none} one {# file} other {# files}} for {who}"
    assert fmt(msg, %{"n" => 0, "who" => "Kim"}) == "none for Kim"
    assert fmt(msg, %{"n" => 1, "who" => "Kim"}) == "1 file for Kim"
    assert fmt(msg, %{"n" => 2.5}) == "2.5 files for {who}"
    assert fmt("It's {x, select, a {A} other {B}}", %{"x" => "a"}) == "It's A"
    assert {:error, "plural \"n\" needs an \"other\" case"} = Icu.parse("{n, plural, one {x}}")
    assert {:error, "unsupported argument type \"number\""} = Icu.parse("{n, number}")
    assert {:error, _} = Icu.parse("{n")
  end

  test "locale negotiation" do
    assert Copy.negotiate("sv-SE, sv;q=0.9, en;q=0.5", ["en", "sv"], "en") == "sv"
    assert Copy.negotiate("fi, *;q=0.1", ["en", "sv"], "en") == "en"
    assert Copy.negotiate(nil, ["sv"], "en") == "sv"
    assert Copy.negotiate("en;q=0, sv", ["en", "sv"], "en") == "sv"
  end

  test "durations" do
    assert Util.parse_duration("P30D") == 30 * 86_400_000
    assert Util.parse_duration("PT1.5S") == 1500
    assert Util.parse_duration("P1WT2H") == 7 * 86_400_000 + 7_200_000
    for bad <- ["P1M", "P1Y", "P", "PT", "30D", 7], do: assert(Util.parse_duration(bad) == nil)
  end

  test "the repository journeys compile" do
    assert {:ok, runtime} = Engine.load(Config.load())
    j = runtime.journeys["J-014"]
    assert j.initial == "add-client"
    assert j.timers == [%{event: "timeout", after: 30 * 86_400_000, target: "abandoned"}]
    assert Enum.map(j.states["add-client"].inputs, & &1.bind) == ["client.name", "client.email"]
  end
end
