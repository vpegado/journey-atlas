defmodule JourneyAtlas.Router do
  @moduledoc "The journey API: the same endpoints, media type and problems as the other engines."
  use Plug.Router
  require Logger
  alias JourneyAtlas.{Copy, Engine, Problem}

  @media_type "application/vnd.journey-atlas+json; version=1"
  @accepted ["application/vnd.journey-atlas+json", "application/json", "application/*", "*/*"]
  @max_body 1_048_576

  plug :check_accept
  plug :match
  plug :dispatch

  get "/journeys" do
    respond(conn, fn ->
      journeys =
        Engine.journeys()
        |> Map.values()
        |> Enum.sort_by(& &1.id)
        |> Enum.map(&%{"id" => &1.id, "name" => &1.name, "version" => &1.version, "links" => %{"self" => %{"href" => "/journeys/#{&1.id}"}}})

      send_json(conn, 200, %{"journeys" => journeys})
    end)
  end

  get "/journeys/:id" do
    respond(conn, fn ->
      j = Engine.journey!(id)

      send_json(conn, 200, %{
        "id" => j.id,
        "name" => j.name,
        "version" => j.version,
        "tier" => j.tier,
        "channels" => j.channels,
        "locales" => j.locales,
        "initial" => j.initial,
        "states" => j.states |> Map.keys() |> Enum.sort(),
        "links" => %{
          "self" => %{"href" => "/journeys/#{j.id}"},
          "instances" => %{"href" => "/journeys/#{j.id}/instances", "method" => "POST"}
        }
      })
    end)
  end

  post "/journeys/:id/instances" do
    respond(conn, fn ->
      Engine.journey!(id)
      {body, conn} = read_json(conn)
      instance = Engine.start(id, body, channel(conn))

      conn
      |> put_resp_header("location", "/journeys/#{id}/instances/#{instance.id}")
      |> send_instance(201, instance)
    end)
  end

  get "/journeys/:id/instances/:iid" do
    respond(conn, fn -> send_instance(conn, 200, Engine.get!(id, iid)) end)
  end

  get "/health" do
    respond(conn, fn ->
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
          JourneyAtlas.Health.read_coverage(rt.config.coverage_files),
          System.system_time(:millisecond),
          days,
          min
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

  get "/journeys/:id/instances/:iid/history" do
    respond(conn, fn -> send_json(conn, 200, %{"entries" => Engine.history(id, iid)}) end)
  end

  post "/journeys/:id/instances/:iid/events/:event" do
    respond(conn, fn ->
      {body, conn} = read_json(conn)
      if_match = conn |> get_req_header("if-match") |> List.first()
      opts = %{if_match: if_match, channel: channel(conn)}

      case Engine.fire(id, iid, event, body || %{}, opts) do
        {:ok, instance} -> send_instance(conn, 200, instance)
        {:precondition_failed, instance} -> send_instance(conn, 412, instance)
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
    ~r{^/journeys/[^/]+/instances/[^/]+/events/[^/]+$}
  ]

  match _ do
    if Enum.any?(@known, &Regex.match?(&1, conn.request_path)),
      do: send_problem(conn, Problem.new(405, "method-not-allowed", "Method not allowed", "#{conn.method} is not allowed here")),
      else: send_problem(conn, Problem.new(404, "not-found", "Not found", "No resource at #{conn.request_path}"))
  end

  # The health dashboard serves HTML as well as JSON, so it does its own negotiation.
  defp check_accept(%{request_path: "/health"} = conn, _opts), do: conn

  defp check_accept(conn, _opts) do
    case get_req_header(conn, "accept") do
      [] ->
        conn

      headers ->
        if Enum.any?(headers, &acceptable?/1),
          do: conn,
          else: conn |> send_problem(Problem.new(406, "not-acceptable", "Not acceptable", "This server serves #{@media_type}")) |> halt()
    end
  end

  defp acceptable?(header) do
    header
    |> String.split(",")
    |> Enum.any?(fn range ->
      [type | params] = range |> String.split(";") |> Enum.map(&String.trim/1)
      q = Enum.find_value(params, fn p -> if String.starts_with?(p, "q="), do: String.slice(p, 2..-1//1) end)
      String.downcase(type) in @accepted and (q == nil or match?({n, _} when n > 0, Float.parse(q)))
    end)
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

  defp channel(conn) do
    case get_req_header(conn, "journey-channel") do
      [c | _] when c != "" -> c
      _ -> "unknown"
    end
  end

  defp send_instance(conn, status, instance) do
    journey = Engine.definition_for(instance)
    accept_language = conn |> get_req_header("accept-language") |> List.first()
    locale = Copy.negotiate(accept_language, journey.locales, Engine.runtime().config.default_locale)

    conn
    |> put_resp_header("etag", Engine.etag(instance))
    |> put_resp_header("content-language", locale)
    |> put_resp_header("vary", "Accept-Language")
    |> send_json(status, Engine.representation(instance, locale, channel(conn)))
  end

  defp send_json(conn, status, body) do
    conn
    |> put_resp_header("content-type", @media_type)
    |> send_resp(status, JSON.encode!(body))
  end

  defp send_problem(conn, problem) do
    conn
    |> put_resp_header("content-type", "application/problem+json")
    |> send_resp(problem.status, JSON.encode!(Problem.to_map(problem)))
  end
end
