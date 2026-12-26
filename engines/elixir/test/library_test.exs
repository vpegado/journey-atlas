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
          if(context[:engine_opts][:identify], do: [], else: [open: true]) ++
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
    opts = Keyword.put(definitions(state), :services, %{}) ++ [database_url: "postgres://unused", open: true]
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

  defp sql(text), do: Postgrex.query!(JourneyAtlas.Store, text, []).rows

  defp kept(finished, abandoned) do
    Map.merge(Fixture.order(), %{
      "data" => %{"name" => "personal"},
      "retention" => %{"finished" => %{"after" => "P30D", "do" => finished}, "abandoned" => %{"after" => "P7D", "do" => abandoned}}
    })
  end

  # Retention as it is stored. The conformance suite covers what clients see of it.
  test "an abandoned instance keeps its history, but not its marked values or whose it was", %{state: state} do
    with_journeys(state, [kept("delete", "redact")], fn ->
      %{id: id} = Engine.start("T-1", %{"name" => "Kim", "order" => %{"size" => "L"}}, "test", nil, session: "s1")
      assert Engine.retain() == false
      assert %{state: "edit"} = JourneyAtlas.Instance.lookup(id)

      sql("UPDATE instances SET updated_at = '2026-01-01T00:00:00.000Z'")
      Engine.retain()
      Engine.retain()
      Process.sleep(50)
      # Nor does its process go on answering for it.
      assert_raise Problem, fn -> Engine.get!("T-1", id) end
      assert sql("SELECT context, state, etag, final, session_id, updated_at FROM instances") ==
               [[~s({"order":{"size":"L"}}), "edit", 2, false, nil, "2026-01-01T00:00:00.000Z"]]

      assert sql("SELECT seq, event, to_state, actor FROM history ORDER BY seq") == [[1, "start", "edit", nil], [2, "redacted", "edit", "system"]]
      assert length(JourneyAtlas.Store.health_rows()) == 1
    end)
  end

  test "an event on an instance another engine removed finds it gone", %{state: state} do
    with_journeys(state, [kept("delete", "delete")], fn ->
      %{id: id} = Engine.start("T-1", %{"name" => "Kim"}, "test")
      before = JourneyAtlas.Store.health_rows()
      sql("UPDATE instances SET updated_at = '2026-01-01T00:00:00.000Z'")
      assert [{^id, 1}] = JourneyAtlas.Store.remove("T-1", true, "2026-02-01T00:00:00.000Z", 0, 10)
      assert sql("SELECT id FROM instances UNION ALL SELECT instance FROM history") == []
      assert [%{final: false, channel: "test"}] = JourneyAtlas.Store.health_rows()
      assert length(before) == 1

      problem = assert_raise Problem, fn -> Engine.fire("T-1", id, "save", %{}, @opts) end
      assert problem.status == 404
      Process.sleep(50)
      assert JourneyAtlas.Instance.lookup(id) == nil
    end)
  end

  test "a session is removed once no instance belongs to it and it has been still for long enough", %{state: state} do
    with_journeys(state, [kept("delete", "delete")], fn ->
      for id <- ["used", "unused", "ended"], do: Engine.open_session!(%{session: id, user: "kim"})
      Engine.start("T-1", %{}, "test", nil, session: "used")
      sql("UPDATE sessions SET created_at = '2026-01-01T00:00:00.000Z'")
      Engine.sign_out("ended")
      Engine.sign_in!("recent", %{user: "robin"})
      sql("UPDATE sessions SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = 'recent'")
      Engine.retain()
      assert length(sql("SELECT id FROM sessions")) == 4
      Engine.retain(60_000)
      assert sql("SELECT id FROM sessions ORDER BY id") == [["ended"], ["recent"], ["used"]]
    end)
  end

  # Erasure as it is stored, as in Node's erasure.test.ts.
  test "a person's instances go from all their sessions, which end and forget them", %{state: state} do
    with_journeys(state, [Fixture.order()], fn ->
      for {session, user} <- [{"s1", "kim"}, {"s2", "kim"}, {"s3", "robin"}] do
        Engine.open_session!(%{session: session, user: user})
        Engine.start("T-1", %{"name" => user}, "test", nil, session: session)
      end

      [[other]] = sql("SELECT id FROM instances WHERE session_id = 's3'")
      assert Engine.erase(user: "kim") == %{erased: 2, postponed: []}
      assert sql("SELECT id FROM instances UNION SELECT instance FROM history") == [[other]]

      assert sql("SELECT id, user_id, ended_at IS NOT NULL, erase_requested_at FROM sessions ORDER BY id") ==
               [["s1", nil, true, nil], ["s2", nil, true, nil], ["s3", "robin", false, nil]]

      assert sql("SELECT version, final, outcome, channel FROM past_instances") == [[1, false, "erased", "test"], [1, false, "erased", "test"]]
      assert_raise FunctionClauseError, fn -> Engine.erase(user: "") end
    end)
  end

  test "a finished instance that must be kept is erased once the time has passed since its last event", %{state: state} do
    retention = %{
      "finished" => %{"after" => "P90D", "do" => "delete", "keepAtLeast" => %{"for" => "P60D", "reason" => "Accounting law"}},
      "abandoned" => %{"after" => "P90D", "do" => "delete"}
    }

    with_journeys(state, [Map.put(Fixture.order(), "retention", retention)], fn ->
      Engine.open_session!(%{session: "s1", user: "kim"})
      %{id: id} = Engine.start("T-1", %{"name" => "Kim"}, "test", nil, session: "s1")
      # One still running is not finished, so it goes at once.
      Engine.start("T-1", %{}, "test", nil, session: "s1")
      for event <- ["save", "send"], do: Engine.fire("T-1", id, event, %{}, @opts)
      assert %{erased: 1, postponed: [%{journey: "T-1", instance: ^id, until: until, reason: "Accounting law"}]} = Engine.erase(user: "kim")
      assert {:ok, until, _} = DateTime.from_iso8601(until)
      assert DateTime.diff(until, DateTime.utc_now(), :day) in 59..60
      Engine.retain()
      assert Engine.get!("T-1", id).state == "done"
      assert sql("SELECT user_id, ended_at FROM sessions") == [["kim", nil]]

      sql("UPDATE instances SET updated_at = '2026-01-01T00:00:00.000Z'")
      Engine.retain()
      assert sql("SELECT id FROM instances") == []
      assert sql("SELECT user_id, ended_at IS NOT NULL FROM sessions") == [[nil, true]]
    end)
  end

  test "what a step being saved starts is erased too", %{state: state} do
    next = put_in(Fixture.order(), ["machine", "states", "done", "then"], %{"journey" => "T-1", "context" => %{"name" => "name"}}) |> Map.put("id", "T-5")
    test = self()

    slow = fn _ctx ->
      send(test, {:running, self()})
      receive do: (:go -> {:ok, %{}})
    end

    with_journeys(state, [Fixture.order(), next], [services: %{"orders.place" => slow}], fn ->
      %{id: id} = Engine.start("T-5", %{"name" => "Kim"}, "test")
      Engine.fire("T-5", id, "save", %{}, @opts)
      step = Task.async(fn -> assert_raise Problem, fn -> Engine.fire("T-5", id, "send", %{}, @opts) end end)
      assert_receive {:running, service}, 2000
      assert Engine.erase(instance: id).erased == 1
      send(service, :go)
      assert Task.await(step).status == 404
      assert sql("SELECT id FROM instances UNION SELECT instance FROM history") == []
    end)
  end

  test "an instance another engine erased is dropped from memory", %{state: state} do
    with_journeys(state, [Fixture.order()], fn ->
      %{id: id} = Engine.start("T-1", %{"name" => "Kim"}, "test")
      assert JourneyAtlas.Instance.lookup(id)
      sql("DELETE FROM instances")
      assert JourneyAtlas.Store.gone([id]) == [id]
      JourneyAtlas.Store.announce_removed([id])
      Process.sleep(200)
      assert JourneyAtlas.Instance.lookup(id) == nil

      # One it missed is found by asking.
      %{id: id} = Engine.start("T-1", %{"name" => "Kim"}, "test")
      sql("DELETE FROM instances")
      send(JourneyAtlas.Changes.Listener, :check)
      Process.sleep(200)
      assert JourneyAtlas.Instance.lookup(id) == nil
    end)
  end

  defp with_journeys(state, journeys, more \\ [], fun) do
    {url, drop} = Fixture.throwaway_database()
    on_exit(drop)
    start_supervised!({JourneyAtlas, Keyword.merge(definitions(state), [journeys: journeys] ++ more) ++ [database_url: url, open: true, sweep_timers: false]})
    fun.()
  end

  # These tests trust plain headers, which a real host must not.
  def identify(conn) do
    case Plug.Conn.get_req_header(conn, "x-session") do
      [session] -> %{session: session, user: conn |> Plug.Conn.get_req_header("x-user") |> List.first()}
      [] -> nil
    end
  end

  def read_only(%{action: :fire, instance: instance}), do: send(:access_test, instance) && false
  def read_only(%{action: :read}), do: true
  def staff(conn), do: Plug.Conn.get_req_header(conn, "x-user") == ["staff"]

  defp as(conn, session, user),
    do:
      conn
      |> Plug.Conn.put_req_header("x-session", session)
      |> then(&if(user, do: Plug.Conn.put_req_header(&1, "x-user", user), else: &1))
      |> JourneyAtlas.Plug.call(JourneyAtlas.Plug.init([]))

  @tag engine: true, engine_opts: [identify: &__MODULE__.identify/1]
  test "an ended session is refused and loses its open streams, and its user keeps the instance" do
    started = conn(:post, "/journeys/T-1/instances") |> as("s1", "kim") |> json()
    path = started["links"]["self"]["href"]
    stream = Task.async(fn -> conn(:get, path <> "/changes") |> as("s1", "kim") end)
    Process.sleep(200)
    Postgrex.query!(JourneyAtlas.Store, "UPDATE sessions SET ended_at = 'now' WHERE id = 's1'", [])
    assert as(conn(:get, path), "s1", "kim").status == 401
    assert as(conn(:post, "/journeys/T-1/instances"), "s1", nil).status == 401
    assert as(conn(:get, path), "s2", "kim").status == 200
    # The stream ends by itself at its next keep-alive, within 15 s, also when the instance keeps changing.
    for n <- 1..3 do
      Process.sleep(4_000)
      JourneyAtlas.Changes.announce(started["instance"], n + 1)
    end

    assert Task.await(stream, 17_000).status == 200
  end

  @tag engine: true, engine_opts: [identify: &__MODULE__.identify/1, access: &__MODULE__.read_only/1, health_access: &__MODULE__.staff/1]
  test "a host can replace the access rule, and open the health dashboard" do
    Process.register(self(), :access_test)
    started = conn(:post, "/journeys/T-1/instances") |> as("s1", "kim") |> json()
    path = started["links"]["self"]["href"]
    assert as(conn(:get, path), "s2", "staff").status == 200
    assert as(conn(:post, path <> "/events/save"), "s2", "staff").status == 404
    id = started["instance"]
    assert_received %{journey: "T-1", id: ^id, session: "s1", user: "kim"}
    assert as(conn(:get, "/health"), "s2", "staff").status == 200
    assert as(conn(:get, "/health"), "s1", nil).status == 403
  end

  @tag engine: true, engine_opts: [identify: &__MODULE__.identify/1]
  test "an instance the host starts for a user is theirs, and one from before sessions is no one's" do
    session = Engine.open_session!(%{session: "from-the-host", user: "kim"})
    theirs = Engine.start("T-1", nil, "web", nil, session: session.id)
    assert as(conn(:get, "/journeys/T-1/instances/#{theirs.id}"), "s1", "kim").status == 200
    nobodys = Engine.start("T-1", nil, "web")
    assert as(conn(:get, "/journeys/T-1/instances/#{nobodys.id}"), "s1", "kim").status == 404
  end

  @tag engine: true, engine_opts: [identify: &__MODULE__.identify/1]
  test "a host signs a session in and out itself, and signing out ends its streams at once" do
    started = conn(:post, "/journeys/T-1/instances") |> as("s1", nil) |> json()
    path = started["links"]["self"]["href"]
    :ok = Engine.sign_in!("s1", %{user: "kim", level: "bankid"})
    assert %{id: "s1", user: "kim", level: "bankid", signed_in_at: at} = Engine.open_session!(%{session: "s1"})
    assert_in_delta at, System.system_time(:millisecond), 5_000
    assert_raise Problem, ~r/no valid session/, fn -> Engine.sign_in!("s1", %{user: "robin"}) end
    assert_raise ArgumentError, fn -> Engine.sign_in!("s1", %{user: ""}) end

    # Another session of the same user keeps its stream.
    mine = Task.async(fn -> conn(:get, path <> "/changes") |> as("s1", nil) end)
    others = Task.async(fn -> conn(:get, path <> "/changes") |> as("s2", "kim") end)
    Process.sleep(200)
    Engine.sign_out("s1")
    assert Task.await(mine, 5_000).status == 200
    assert Task.yield(others, 200) == nil
    Task.shutdown(others, :brutal_kill)

    assert as(conn(:get, path), "s1", nil).status == 401
    assert_raise Problem, fn -> Engine.sign_in!("s1", %{user: "kim"}) end
    # A session that has started nothing can be ended too.
    Engine.sign_out("s3")
    assert as(conn(:get, path), "s3", "kim").status == 401
  end

  test "a host must choose who may reach an instance", %{state: state} do
    start = &JourneyAtlas.start_link(definitions(state) ++ &1)
    assert_raise ArgumentError, ~r/choose who may reach an instance/, fn -> start.([]) end
    assert_raise ArgumentError, ~r/choose who may reach an instance/, fn -> start.(open: false) end
    assert_raise ArgumentError, ~r/not both/, fn -> start.(open: true, identify: fn _ -> nil end) end
  end

  test "access rules need identify", %{state: state} do
    for option <- [:access, :health_access],
        do: assert_raise(ArgumentError, ~r/need :identify/, fn -> JourneyAtlas.start_link(definitions(state) ++ [{:open, true}, {option, fn _ -> true end}]) end)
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

  test "every engine gives a key the same place" do
    alias JourneyAtlas.Releases
    # The same places are in the tests of the Node and Java engines.
    for {key, place} <- [{"kim", 5147}, {"åsa", 935}, {"device-7", 5055}] do
      refute Releases.takes_candidate?("T-1", 2, key, place)
      assert Releases.takes_candidate?("T-1", 2, key, place + 1)
    end

    assert Enum.map([0, 0.07, 62.5, 100], &Releases.stored_share/1) == [0, 7, 6250, 10_000]
    for share <- [-1, 100.01, 0.123, "5", nil], do: assert_raise(ArgumentError, fn -> Releases.stored_share(share) end)
  end

  test "a candidate gets its share by key, and its own retention applies to the instances on it", %{state: state} do
    rule = fn after_ -> %{"after" => after_, "do" => "delete"} end
    kept = Map.put(rule.("P30D"), "keepAtLeast", %{"for" => "P10D", "reason" => "Accounting law"})
    current = Map.put(Fixture.order(), "retention", %{"finished" => kept, "abandoned" => rule.("P30D")})
    candidate = Map.merge(Fixture.order(), %{"version" => 2, "retention" => %{"finished" => rule.("P5D"), "abandoned" => rule.("P5D")}})

    with_journeys(state, [current], [candidates: [candidate]], fn ->
      none = %{journey: "T-1", current: 1, candidate: 2, share: 0, changes: []}
      assert Engine.releases() == [none]
      assert %{share: 50.6, changes: [%{share: 50.6, by: "kim", reason: "Try"}]} = Engine.release("T-1", share: 50.6, by: "kim", reason: "Try")
      assert Engine.start("T-1", %{}, "test", nil, key: "device-7").version == 2
      %{id: id, version: 1} = Engine.start("T-1", %{}, "test", nil, key: "kim")
      Engine.start("T-1", %{}, "test", nil, from: id)
      assert sql("SELECT release_key, version FROM instances ORDER BY release_key, version") == [["device-7", 2], ["kim", 1], ["kim", 1]]
      assert_raise ArgumentError, fn -> Engine.start("T-1", %{}, "test", nil, key: "") end
      assert_raise ArgumentError, ~r/needs by/, fn -> Engine.release("T-1", share: 5, by: "", reason: "x") end

      sql("UPDATE instances SET final = true, outcome = 'success', updated_at = to_char(now() - interval '6 days', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')")
      assert %{erased: 0, postponed: [_]} = Engine.erase(instance: id)
      sql("UPDATE instances SET erase_requested_at = NULL")
      Engine.retain()
      assert sql("SELECT DISTINCT version FROM instances") == [[1]]
      assert sql("SELECT version FROM past_instances") == [[2]]
    end)
  end
end
