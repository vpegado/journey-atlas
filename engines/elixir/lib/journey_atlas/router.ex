defmodule JourneyAtlas.Router do
  @moduledoc """
  The journey API: the same endpoints, media type and problems as the other engines. Hosts mount
  `JourneyAtlas.Plug`, which strips the base path and passes other paths on.
  """
  use Plug.Router
  require Logger
  alias JourneyAtlas.{Changes, Copy, Engine, Problem, Schemas}

  # A step's body differs by language, and by the component versions the app said it has.
  @vary "Accept-Language, Journey-Components"

  @media_type "application/vnd.journey-atlas+json; version=1"
  @accepted ["application/vnd.journey-atlas+json", "application/json", "application/*", "*/*"]
  @max_body 1_048_576
  @event_stream ["text/event-stream", "text/*", "*/*"]
  @changes ~r{^/journeys/[^/]+/instances/[^/]+/changes$}
  @keep_alive_ms 15_000

  plug(:check_accept)
  plug(:journey_by_path)
  plug(:match)
  plug(:dispatch)

  get "/journeys" do
    respond(conn, fn ->
      journeys =
        Engine.journeys()
        |> Map.values()
        |> Enum.sort_by(& &1.id)
        |> Enum.map(
          &%{
            "id" => &1.id,
            "name" => &1.name,
            "path" => &1.path,
            "version" => &1.version,
            "links" => %{"self" => %{"href" => "#{base()}/journeys/#{&1.id}"}}
          }
        )
        |> Enum.map(fn j ->
          rt = Engine.runtime()
          candidate = rt.candidates[j["id"]]
          if rt.inspector, do: Map.put(j, "candidate", candidate && candidate.version), else: j
        end)

      send_json(conn, 200, %{"journeys" => journeys})
    end)
  end

  get "/journeys/:id" do
    respond(conn, fn ->
      j = asked_version!(conn, id)

      send_json(conn, 200, %{
        "id" => j.id,
        "name" => j.name,
        "path" => j.path,
        "version" => j.version,
        "tier" => j.tier,
        "channels" => j.channels,
        "locales" => j.locales,
        "initial" => j.initial,
        "states" => j.states |> Map.keys() |> Enum.sort(),
        "stages" =>
          Enum.map(j.stages, fn s ->
            %{"id" => s.id, "states" => s.states} |> then(&if(s.enter, do: Map.put(&1, "enter", s.enter), else: &1))
          end),
        "links" => %{
          "self" => %{"href" => "#{base()}/journeys/#{j.id}"},
          "instances" => %{"href" => "#{base()}/journeys/#{j.id}/instances", "method" => "POST"}
        }
      })
    end)
  end

  # The version of a journey a request asks for with ?version=, or its current one.
  defp asked_version!(conn, id), do: Engine.journey_version!(id, version_param(fetch_query_params(conn).query_params["version"]))

  defp version_param(nil), do: nil

  defp version_param(text) do
    if Regex.match?(~r/\A[1-9]\d{0,8}\z/, text),
      do: String.to_integer(text),
      else: raise(Problem.new(400, "bad-request", "Bad request", "version must be a whole number above 0"))
  end

  get "/journeys/:id/definition" do
    respond(conn, fn ->
      inspector!(conn)
      send_json(conn, 200, Engine.definition(asked_version!(conn, id)))
    end)
  end

  post "/journeys/:id/states/:state/preview" do
    respond(conn, fn ->
      inspector!(conn)
      journey = asked_version!(conn, id)
      {body, conn} = read_json(conn)
      accept_language = conn |> get_req_header("accept-language") |> List.first()
      locale = Copy.negotiate(accept_language, journey.locales, Engine.runtime().default_locale)

      conn
      |> put_resp_header("content-language", locale)
      |> put_resp_header("vary", @vary)
      |> send_json(200, Engine.preview(journey, state, body, locale, channel(conn), components(conn)))
    end)
  end

  get "/journeys/:id/source" do
    respond(conn, fn ->
      inspector!(conn)
      Engine.journey!(id)

      case Engine.source(id) do
        nil -> raise Problem.new(404, "not-found", "Source not found", "The host gave no source file for #{id}")
        source -> send_json(conn, 200, source)
      end
    end)
  end

  get "/copy/source" do
    respond(conn, fn ->
      inspector!(conn)
      send_json(conn, 200, %{"files" => Engine.runtime().copy_sources})
    end)
  end

  get "/authoring" do
    respond(conn, fn ->
      inspector!(conn)
      send_json(conn, 200, Engine.authoring_options())
    end)
  end

  post "/drafts/validate" do
    respond(conn, fn ->
      inspector!(conn)
      {body, conn} = read_json(conn)

      errors =
        case compile_draft!(body) do
          {:ok, _, _} -> []
          {:error, errors} -> errors
        end

      send_json(conn, 200, %{"errors" => errors})
    end)
  end

  post "/drafts/preview" do
    respond(conn, fn ->
      inspector!(conn)
      {body, conn} = read_json(conn)
      result = compile_draft!(body)

      unless is_binary(body["state"]),
        do: raise(Problem.new(400, "bad-request", "Bad request", "The body has no state"))

      case result do
        {:error, errors} ->
          raise Problem.new(422, "invalid-journey", "Invalid journey", "The draft does not validate", %{"errors" => errors})

        {:ok, journey, catalog} ->
          accept_language = conn |> get_req_header("accept-language") |> List.first()
          locale = Copy.negotiate(accept_language, journey.locales, Engine.runtime().default_locale)
          preview = Engine.preview_journey(journey, catalog, body["state"], body["context"], locale, channel(conn), components(conn))

          conn
          |> put_resp_header("content-language", locale)
          |> put_resp_header("vary", @vary)
          |> send_json(200, preview)
      end
    end)
  end

  post "/journeys/:id/instances" do
    respond(conn, fn ->
      caller = caller!(conn)
      Engine.journey!(id)
      {body, conn} = read_json(conn)
      # What a client may set is for the version it gets to say.
      chosen = Engine.choose(id, Map.to_list(caller || %{}))
      context = Engine.client_context!(chosen, body)
      session = caller && Engine.open_session!(caller)
      instance = Engine.start(id, context, channel(conn), client(conn), session: session && session.id, key: caller[:key], chosen: chosen)

      conn
      |> put_resp_header("location", "#{base()}/journeys/#{id}/instances/#{instance.id}")
      |> send_instance(201, instance, session)
    end)
  end

  get "/journeys/:id/instances/:iid" do
    respond(conn, fn ->
      session = allow!(conn, id, iid, :read)
      send_instance(conn, 200, Engine.get!(id, iid), session)
    end)
  end

  get "/health" do
    respond(conn, fn ->
      if Engine.runtime().identify && Engine.runtime().health_access.(conn) != true,
        do: raise(Problem.new(403, "forbidden", "Forbidden", "The health dashboard is not open to this request"))

      conn = fetch_query_params(conn)
      days = parse_days(conn.query_params["days"] || "28")
      min = parse_min(conn.query_params["min"] || "20")

      if days == nil or min == nil,
        do: raise(Problem.new(400, "bad-request", "Bad request", "days must be above 0, and min a whole number of at least 1"))

      rt = Engine.runtime()

      report =
        JourneyAtlas.Health.report(
          Map.values(rt.journeys),
          JourneyAtlas.Store.health_rows(),
          JourneyAtlas.Health.coverage_of(rt.coverage.()),
          System.system_time(:millisecond),
          days,
          min,
          for(release <- Engine.releases(), do: {rt.candidates[release.journey], release})
        )

      accept = conn |> get_req_header("accept") |> Enum.join(",") |> String.downcase()
      json = String.contains?(accept, "application/json") and not String.contains?(accept, "text/html")

      conn
      |> put_resp_header("content-type", if(json, do: "application/json", else: "text/html; charset=utf-8"))
      |> put_resp_header("cache-control", "no-store")
      |> put_resp_header("vary", "Accept")
      |> send_resp(200, if(json, do: JSON.encode!(report), else: JourneyAtlas.Health.html(report)))
    end)
  end

  get "/journeys/:id/instances/:iid/changes" do
    case respond(conn, fn -> open_changes(conn, id, iid) end) do
      {conn, etag, caller} -> stream_changes(conn, id, iid, caller, next_keep_alive(), 0, etag)
      conn -> conn
    end
  end

  get "/journeys/:id/instances/:iid/history" do
    respond(conn, fn ->
      allow!(conn, id, iid, :read)
      conn |> personal() |> send_json(200, %{"entries" => Engine.history(id, iid)})
    end)
  end

  post "/journeys/:id/instances/:iid/events/:event" do
    respond(conn, fn ->
      session = allow!(conn, id, iid, :fire)
      {body, conn} = read_json(conn)
      if_match = conn |> get_req_header("if-match") |> List.first()
      opts = %{if_match: if_match, channel: channel(conn), client: client(conn), session: session}

      case Engine.step(id, iid, event, body || %{}, opts) do
        {:ok, instance, stepped} -> conn |> signed_in(session, stepped) |> send_instance(200, instance, stepped)
        {:precondition_failed, instance} -> send_instance(conn, 412, instance, session)
      end
    end)
  end

  @known [
    ~r{^/health$},
    ~r{^/journeys$},
    ~r{^/journeys/[^/]+$},
    ~r{^/journeys/[^/]+/instances$},
    ~r{^/journeys/[^/]+/instances/[^/]+$},
    ~r{^/journeys/[^/]+/instances/[^/]+/history$},
    @changes,
    ~r{^/journeys/[^/]+/instances/[^/]+/events/[^/]+$}
  ]
  @inspector [
    ~r{^/journeys/[^/]+/definition$},
    ~r{^/journeys/[^/]+/states/[^/]+/preview$},
    ~r{^/journeys/[^/]+/source$},
    ~r{^/copy/source$},
    ~r{^/authoring$},
    ~r{^/drafts/validate$},
    ~r{^/drafts/preview$}
  ]

  match _ do
    known = if Engine.runtime().inspector, do: @known ++ @inspector, else: @known

    if Enum.any?(known, &Regex.match?(&1, path(conn))),
      do:
        send_problem(
          conn,
          Problem.new(
            405,
            "method-not-allowed",
            "Method not allowed",
            "#{conn.method} is not allowed here"
          )
        ),
      else:
        send_problem(
          conn,
          Problem.new(404, "not-found", "Not found", "No resource at #{conn.request_path}")
        )
  end

  defp base, do: Engine.runtime().base_path

  # Who a request comes from; nil when sessions are off. No session is 401, before anything else is told.
  defp caller!(conn) do
    if identify = Engine.runtime().identify do
      case identify.(conn) do
        nil ->
          raise Engine.no_session()

        %{session: session} = caller when is_binary(session) and session not in ["", "system"] ->
          user = Map.get(caller, :user)
          unless user == nil or (is_binary(user) and user != ""), do: raise(ArgumentError, "identify must return a user id or nil")
          %{session: session, user: user, key: Map.get(caller, :key)}

        _ ->
          raise ArgumentError, "identify must return nil or a map with a session id, which cannot be \"system\""
      end
    end
  end

  # Checked before an instance is read or its body answered, since reading a step can pause its
  # timer and a 412 holds the whole step.
  defp allow!(conn, id, iid, action) do
    caller = caller!(conn)
    if caller, do: Engine.authorize!(caller, id, iid, action)
  end

  # The headers the host adds when a step signed its session in, such as its new token.
  defp signed_in(conn, before, %{signed_in_at: at} = session) when at != nil and before != nil do
    if at == before.signed_in_at,
      do: conn,
      else: Enum.reduce(Engine.runtime().on_sign_in.(conn, session), conn, fn {k, v}, conn -> put_resp_header(conn, k, v) end)
  end

  defp signed_in(conn, _before, _session), do: conn

  # With sessions on, what one person sees must not be kept for the next.
  defp personal(conn), do: if(Engine.runtime().identify, do: put_resp_header(conn, "cache-control", "no-store"), else: conn)

  # The inspector's endpoints exist only when the host turns them on.
  defp inspector!(conn) do
    unless Engine.runtime().inspector,
      do: raise(Problem.new(404, "not-found", "Not found", "No resource at #{conn.request_path}"))
  end

  # The path within the API, after any base path.
  # A journey's path names it in a URL as its id does.
  defp journey_by_path(%{path_info: ["journeys", id_or_path | rest]} = conn, _opts),
    do: %{conn | path_info: ["journeys", Engine.journey_id_for(id_or_path) | rest]}

  defp journey_by_path(conn, _opts), do: conn

  defp path(conn), do: "/" <> Enum.join(conn.path_info, "/")

  # The health dashboard serves HTML as well as JSON, and change streams serve events, so they do
  # their own negotiation.
  defp check_accept(%{path_info: ["health"]} = conn, _opts), do: conn

  defp check_accept(conn, _opts) do
    cond do
      conn.method == "GET" and Regex.match?(@changes, path(conn)) ->
        conn

      accepts?(conn, @accepted) ->
        conn

      true ->
        conn |> send_problem(Problem.new(406, "not-acceptable", "Not acceptable", "This server serves #{@media_type}")) |> halt()
    end
  end

  defp accepts?(conn, types) do
    case get_req_header(conn, "accept") do
      [] -> true
      headers -> Enum.any?(headers, &acceptable?(&1, types))
    end
  end

  defp acceptable?(header, types) do
    header
    |> String.split(",")
    |> Enum.any?(fn range ->
      [type | params] = range |> String.split(";") |> Enum.map(&String.trim/1)
      q = Enum.find_value(params, fn p -> if String.starts_with?(p, "q="), do: String.slice(p, 2..-1//1) end)
      String.downcase(type) in types and (q == nil or match?({n, _} when n > 0, Float.parse(q)))
    end)
  end

  # The instance's versions as server-sent events: the current one first, then each newer one, with
  # a keep-alive comment that also reads the version again. See "Changes" in engines/README.md.
  # Subscribed before the read, so a change saved in between is not missed.
  defp open_changes(conn, id, iid) do
    unless accepts?(conn, @event_stream),
      do: raise(Problem.new(406, "not-acceptable", "Not acceptable", "This resource is served as text/event-stream"))

    caller = caller!(conn)
    if caller, do: Engine.authorize!(caller, id, iid, :read)
    Changes.subscribe(iid, caller && caller.session)

    instance =
      try do
        Engine.get!(id, iid)
      rescue
        e ->
          Changes.unsubscribe(iid, caller && caller.session)
          reraise e, __STACKTRACE__
      end

    conn =
      conn
      |> put_resp_header("content-type", "text/event-stream")
      |> put_resp_header("cache-control", "no-store")
      |> send_chunked(200)

    {conn, instance.etag, caller}
  end

  # Ends when a write fails, which means the client has gone.
  defp stream_changes(conn, id, iid, caller, due, last, etag) when etag > last do
    case chunk(conn, "event: change\ndata: #{JSON.encode!(%{"etag" => "\"v#{etag}\""})}\n\n") do
      {:ok, conn} -> stream_changes(conn, id, iid, caller, due, etag, etag)
      {:error, _} -> done_streaming(conn, iid, caller)
    end
  end

  defp stream_changes(conn, id, iid, caller, due, last, _etag) do
    receive do
      {:instance_changed, ^iid, etag} ->
        stream_changes(conn, id, iid, caller, due, last, etag)

      :session_ended ->
        done_streaming(conn, iid, caller)
    after
      # Due whether or not the instance changes, since access is checked again then.
      max(0, due - System.monotonic_time(:millisecond)) ->
        with {:ok, conn} <- chunk(conn, ": keep-alive\n\n"),
             etag when is_integer(etag) <- current_etag(id, iid, caller, last) do
          stream_changes(conn, id, iid, caller, next_keep_alive(), last, etag)
        else
          _ -> done_streaming(conn, iid, caller)
        end
    end
  end

  defp next_keep_alive, do: System.monotonic_time(:millisecond) + @keep_alive_ms

  # Asks for access again, so a session that has ended does not keep its streams.
  defp current_etag(id, iid, caller, last) do
    if caller, do: Engine.authorize!(caller, id, iid, :read)
    Engine.get!(id, iid).etag
  rescue
    Problem -> if caller, do: :refused, else: last
    _ -> last
  end

  defp done_streaming(conn, iid, caller) do
    Changes.unsubscribe(iid, caller && caller.session)
    conn
  end

  defp respond(conn, fun) do
    fun.()
  rescue
    p in Problem ->
      send_problem(conn, p)

    e ->
      Logger.error(Exception.format(:error, e, __STACKTRACE__))
      send_problem(conn, Problem.new(500, "internal", "Internal error", "The engine failed; see its log"))
  end

  defp parse_days(text) do
    case Float.parse(text) do
      {n, ""} when n > 0 -> if n == trunc(n), do: trunc(n), else: n
      _ -> nil
    end
  end

  defp parse_min(text) do
    case Integer.parse(text) do
      {n, ""} when n >= 1 -> n
      _ -> nil
    end
  end

  # A draft's body, { journey, copy?, ... }, compiled: copy holds catalog entries over the loaded ones.
  defp compile_draft!(body) do
    unless is_map(body),
      do: raise(Problem.new(400, "bad-request", "Bad request", "The body must be a JSON object"))

    unless Map.has_key?(body, "journey"),
      do: raise(Problem.new(400, "bad-request", "Bad request", "The body has no journey"))

    copy = body["copy"]

    unless copy == nil or is_map(copy),
      do: raise(Problem.new(400, "bad-request", "Bad request", "copy must be an object of catalog entries"))

    Engine.compile_draft(body["journey"], copy)
  end

  defp read_json(conn) do
    case read_body(conn, length: @max_body) do
      {:ok, "", conn} ->
        {nil, conn}

      {:ok, text, conn} ->
        case text |> String.trim() |> decode() do
          {:ok, value} -> {value, conn}
          :error -> raise Problem.new(400, "bad-request", "Bad request", "The body is not valid JSON")
        end

      {:more, _, _} ->
        raise Problem.new(413, "bad-request", "Body too large", "The body is over 1 MiB")
    end
  end

  defp decode(""), do: {:ok, nil}

  defp decode(text) do
    case JSON.decode(text) do
      {:ok, value} -> {:ok, value}
      {:error, _} -> :error
    end
  end

  # The representation, with the instance settled for a fallback step: see Engine.settle_fallback/4.
  defp represent(instance, locale, channel, client, components, session) do
    representation = Engine.representation(instance, locale, channel, components, session)
    Engine.settle_fallback(instance, representation["fallback"], channel, client)
    representation
  end

  # The component versions the app says it has, from Journey-Components, or nil.
  defp components(conn) do
    conn |> get_req_header("journey-components") |> Enum.join(",") |> then(&if(&1 == "", do: nil, else: &1)) |> Schemas.parse_app_components()
  end

  # The app and its version, from Journey-Client, or nil.
  defp client(conn) do
    case conn |> get_req_header("journey-client") |> List.first() |> then(&(&1 && String.trim(&1))) do
      c when c in [nil, ""] -> nil
      c -> c
    end
  end

  defp channel(conn) do
    case get_req_header(conn, "journey-channel") do
      [c | _] when c != "" -> c
      _ -> "unknown"
    end
  end

  defp send_instance(conn, status, instance, session) do
    journey = Engine.definition_for(instance)
    accept_language = conn |> get_req_header("accept-language") |> List.first()
    locale = Copy.negotiate(accept_language, journey.locales, Engine.runtime().default_locale)

    conn
    |> put_resp_header("etag", Engine.etag(instance))
    |> put_resp_header("content-language", locale)
    |> put_resp_header("vary", @vary)
    |> personal()
    |> send_json(status, represent(instance, locale, channel(conn), client(conn), components(conn), session))
  end

  defp send_json(conn, status, body) do
    conn
    |> put_resp_header("content-type", @media_type)
    |> send_resp(status, JSON.encode!(body))
  end

  defp send_problem(conn, problem) do
    # A 401 must name a scheme; how a session is proven is the host's own.
    conn = if problem.status == 401, do: put_resp_header(conn, "www-authenticate", "Journey-Session"), else: conn

    conn
    |> put_resp_header("content-type", "application/problem+json")
    |> send_resp(problem.status, JSON.encode!(Problem.to_map(problem)))
  end
end
