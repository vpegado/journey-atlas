defmodule JourneyAtlas.LibraryTest do
  # The engine as a host uses it: its own design system, handlers and providers, given as values.
  # One engine runs per node, so these run one at a time.
  use ExUnit.Case, async: false
  @moduletag :capture_log
  import Plug.Test
  alias JourneyAtlas.{Engine, Fixture, Problem}

  @opts %{if_match: nil, channel: "test"}

  # Handlers whose behaviour the tests change, through an Agent.
  defp handlers(state) do
    get = fn key -> Agent.get(state, &Map.fetch!(&1, key)) end

    bump = fn key ->
      Agent.get_and_update(state, &{&1[key] + 1, Map.update!(&1, key, fn n -> n + 1 end)})
    end

    [
      services: %{"orders.place" => fn _ -> {:ok, %{"order" => %{"placed" => true}}} end},
      providers: %{
        "profile.lookup" => fn ctx ->
          n = bump.(:profile)

          if get.(:profile_fails),
            do: {:error, "profiles are down"},
            else: {:ok, %{"profile" => %{"displayName" => "#{ctx["name"]} (#{n})"}}}
        end,
        "queue.position" => fn _ -> {:ok, %{"queue" => %{"position" => bump.(:queue)}}} end,
        "receipt.fetch" => fn _ ->
          bump.(:receipt)

          if get.(:receipt_fails),
            do: raise("no receipt yet"),
            else: {:ok, %{"receipt" => %{"id" => "r-1"}}}
        end
      }
    ]
  end

  defp definitions(state),
    do:
      [
        journeys: [Fixture.order(), Fixture.queue(), Fixture.caller()],
        components: Fixture.components(),
        copy: Fixture.copy()
      ] ++ handlers(state)

  setup context do
    {:ok, state} =
      Agent.start_link(fn ->
        %{profile: 0, queue: 0, receipt: 0, profile_fails: false, receipt_fails: true}
      end)

    if context[:engine] do
      {url, drop} = Fixture.throwaway_database()
      test = self()

      opts =
        definitions(state) ++
          [database_url: url, analytics: &send(test, {:analytics, &1}), timer_poll_ms: 100] ++
          List.wrap(context[:engine_opts])

      start_supervised!({JourneyAtlas, opts})
      on_exit(drop)
    end

    %{state: state}
  end

  defp set(state, key, value), do: Agent.update(state, &Map.put(&1, key, value))

  test "validation: providers, onLoadError and the host design system", %{state: state} do
    defs = definitions(state)
    assert {:ok, _} = JourneyAtlas.compile(defs)

    errors_for = fn edit, more ->
      states = edit.(Fixture.order()["machine"]["states"])
      journey = put_in(Fixture.order(), ["machine", "states"], states)

      {:error, errors} =
        JourneyAtlas.compile(Keyword.merge(defs, [journeys: [{"order.json", journey}]] ++ more))

      Enum.join(errors, "\n")
    end

    assert errors_for.(& &1, providers: %{}) ==
             "order.json: T-1: machine.states.review.load: provider \"profile.lookup\" has no implementation in this engine"

    assert errors_for.(&put_in(&1, ["edit", "onLoadError"], "offline"), []) =~
             ~s(edit.onLoadError: only a state with "load")

    assert errors_for.(&put_in(&1, ["review", "onLoadError"], "nowhere"), []) =~
             ~s(review.onLoadError: "nowhere" is not a state)

    assert errors_for.(&put_in(&1, ["offline", "load"], ["profile.lookup"]), []) =~
             ~s(review.onLoadError: "offline" has a load of its own)

    assert errors_for.(&put_in(&1, ["review", "load"], []), []) =~
             "review.load: must be a provider name or a list"

    # Views are checked against the host's components, not this repository's.
    assert errors_for.(&put_in(&1, ["done", "view", "component"], "Confirmation@1"), []) =~
             ~s(unknown component "Confirmation")

    bad =
      Fixture.components() ++
        [%{"component" => "Page", "version" => "1.1.0"}, %{"version" => "1.0.0"}]

    assert {:error,
            [
              "component schema \"Page\": version 1 is defined twice",
              "component schema #4: needs a \"component\" name"
            ]} =
             JourneyAtlas.compile(Keyword.merge(defs, journeys: [], components: bad))

    # Another major version of a component is kept beside it.
    kept = Fixture.components() ++ [%{"component" => "Page", "version" => "2.0.0"}]
    assert {:ok, _} = JourneyAtlas.compile(Keyword.merge(defs, journeys: [], components: kept))

    # A downgrade is checked when the schemas load: one major down, real props, and nothing the
    # person needs dropped.
    page2 = fn downgrade ->
      %{
        "component" => "Page",
        "version" => "2.0.0",
        "props" => %{
          "heading" => %{"type" => "text", "required" => true},
          "size" => %{"type" => "string", "enum" => ["s", "l"]},
          "go" => %{"type" => "action"}
        },
        "downgrade" => downgrade
      }
    end

    errors = fn downgrade ->
      case JourneyAtlas.compile(Keyword.merge(defs, journeys: [], components: Fixture.components() ++ [page2.(downgrade)])) do
        {:ok, _} -> []
        {:error, errors} -> errors
      end
    end

    assert errors.(%{"to" => 1, "rename" => %{"heading" => "title"}, "drop" => ["size"], "values" => %{"size" => %{"l" => "s"}}}) == []
    assert errors.(%{"none" => "the layout cannot be shown in version 1"}) == []
    assert errors.(%{"to" => 0}) == [~s(component schema "Page": "downgrade.to" must be 1, the major version before)]
    assert Enum.join(errors.(%{"to" => 1, "drop" => ["go"]})) =~ ~s(cannot drop "go": an action, a bind or required text)
    assert Enum.join(errors.(%{"to" => 1, "drop" => ["heading"]})) =~ ~s(cannot drop "heading")
    assert Enum.join(errors.(%{"to" => 1, "rename" => %{"title" => "heading"}})) =~ ~s("downgrade.rename" names "title", which is not a prop)
    assert Enum.join(errors.(%{"to" => 1, "values" => %{"size" => %{"m" => "s"}}})) =~ ~s("downgrade.values.size" maps "m", which size does not take)
    assert Enum.join(errors.(%{"none" => ""})) =~ ~s("downgrade.none" must say why)
  end

  test "an engine whose journeys do not validate does not start", %{state: state} do
    opts = Keyword.put(definitions(state), :services, %{}) ++ [database_url: "postgres://unused"]
    assert {:error, {:invalid_journeys, errors}} = JourneyAtlas.start_link(opts)
    assert Enum.any?(errors, &(&1 =~ ~s("orders.place" has no implementation)))
  end

  @tag :engine
  test "a state loads its providers each time an instance comes to rest in it", %{state: state} do
    started = Engine.start("T-1", nil, "web")
    {:ok, reviewed} = Engine.fire("T-1", started.id, "save", %{"name" => "Kim"}, @opts)
    assert reviewed.state == "review"
    assert reviewed.context["profile"] == %{"displayName" => "Kim (1)"}

    assert Engine.representation(reviewed, "en", "web")["view"]["props"]["title"] ==
             "Hello, Kim (1)"

    assert {:ok, %{state: "done"}} = Engine.fire("T-1", started.id, "send", %{}, @opts)

    # A failing provider sends the instance to onLoadError, keeping nothing it would have loaded.
    other = Engine.start("T-1", nil, "web")
    set(state, :profile_fails, true)
    {:ok, offline} = Engine.fire("T-1", other.id, "save", %{"name" => "Ana"}, @opts)
    assert offline.state == "offline"
    refute Map.has_key?(offline.context, "profile")
    assert_received {:analytics, %{"to" => "offline", "event" => "save"}}
    assert Enum.map(Engine.history("T-1", other.id), & &1["to"]) == ["edit", "offline"]

    # Coming back to the state loads again.
    set(state, :profile_fails, false)
    {:ok, retried} = Engine.fire("T-1", other.id, "retry", %{}, @opts)
    assert retried.state == "review"

    assert retried.context["profile"] == %{
             "displayName" => "Ana (#{Agent.get(state, & &1.profile)})"
           }
  end

  @tag :engine
  test "a provider without onLoadError fails the transition and saves nothing; on start, on events and on timers",
       %{state: state} do
    started = Engine.start("T-2", nil, "web")
    assert started.context == %{"queue" => %{"position" => 1}}

    problem = assert_raise Problem, fn -> Engine.fire("T-2", started.id, "cancel", %{}, @opts) end
    assert {problem.status, problem.slug} == {502, "invoke-failed"}
    assert problem.detail =~ ~r/^receipt.fetch: no receipt yet/
    assert Engine.get!("T-2", started.id).etag == 1

    # A timer whose provider fails stays due, and fires at a later sweep.
    Process.sleep(1_500)
    assert Engine.get!("T-2", started.id).state == "waiting"
    set(state, :receipt_fails, false)
    Process.sleep(400)
    over = Engine.get!("T-2", started.id)
    assert over.state == "over"
    assert over.context["receipt"] == %{"id" => "r-1"}
  end

  @tag :engine
  test "a caller that could not go on when the journey it called ended does at a later sweep", %{state: state} do
    started = Engine.start("T-4", nil, "web")
    {:ok, waiting} = Engine.fire("T-4", started.id, "order", %{}, @opts)
    assert waiting.state == "ordering"
    {:ok, _} = Engine.fire("T-1", waiting.call.id, "save", %{"name" => "Kim"}, @opts)
    # The receipt fails, so the called journey ends but its caller still waits.
    {:ok, done} = Engine.fire("T-1", waiting.call.id, "send", %{}, %{if_match: nil, channel: "ios", client: "app/1"})
    assert done.state == "done"
    Process.sleep(300)
    assert Engine.get!("T-4", started.id).etag == 2

    set(state, :receipt_fails, false)
    Process.sleep(400)
    ordered = Engine.get!("T-4", started.id)
    assert {ordered.state, ordered.etag, ordered.call} == {"ordered", 3, nil}
    assert ordered.context == %{"who" => "Kim", "receipt" => %{"id" => "r-1"}}
    # It is recorded as returned by whoever ended the called journey, not by the sweeper.
    assert %{"event" => "return:success", "channel" => "ios", "client" => "app/1"} = List.last(Engine.history("T-4", started.id))
  end

  @tag engine: true, engine_opts: [base_path: "/atlas/"]
  test "the plug serves under a base path and leaves other paths to the host" do
    plug = fn conn -> JourneyAtlas.Plug.call(conn, JourneyAtlas.Plug.init([])) end

    elsewhere = plug.(conn(:get, "/elsewhere"))
    refute elsewhere.halted
    assert elsewhere.state == :unset

    list = plug.(conn(:get, "/atlas/journeys"))
    assert list.halted

    assert list |> json() |> get_in(["journeys", Access.all(), "links", "self", "href"]) == [
             "/atlas/journeys/T-1",
             "/atlas/journeys/T-2",
             "/atlas/journeys/T-4"
           ]

    created = plug.(conn(:post, "/atlas/journeys/T-1/instances"))
    assert created.status == 201
    body = json(created)
    assert Plug.Conn.get_resp_header(created, "location") == [body["links"]["self"]["href"]]
    assert body["links"]["self"]["href"] =~ ~r{^/atlas/journeys/T-1/instances/[0-9a-f]+$}
    assert body["actions"]["save"]["href"] == body["links"]["self"]["href"] <> "/events/save"

    # As Phoenix's forward mounts it: the host has already stripped the base path.
    assert plug.(%{conn(:get, "/journeys/T-1") | script_name: ["atlas"]}).status == 200

    # A host that serves only the engine has it answer every path.
    not_found =
      JourneyAtlas.Plug.call(
        conn(:get, "/elsewhere"),
        JourneyAtlas.Plug.init(pass_through: false)
      )

    assert {not_found.status, json(not_found)["type"]} ==
             {404, "https://atlas.example.com/problems/not-found"}
  end

  defp json(conn), do: JSON.decode!(conn.resp_body)
end
