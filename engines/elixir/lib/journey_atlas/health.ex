defmodule JourneyAtlas.Health do
  @moduledoc """
  The health dashboard: rates each journey against its health thresholds. See "Health dashboard"
  in engines/README.md, which every engine follows to the number.
  """

  @dimensions ~w(effectiveness efficiency satisfaction coverage inclusion)
  @metrics %{
    "success_rate" => {"effectiveness", "higher"},
    "median_minutes_to_final" => {"efficiency", "lower"},
    "task_csat" => {"satisfaction", "higher"},
    "transitions_tested" => {"coverage", "higher"},
    "max_completion_gap_between_groups" => {"inclusion", "lower"}
  }
  @ratings ["green", "amber", "red"]

  @doc "Validates a journey's health block. Returns {thresholds or nil, error messages}."
  def check(nil), do: {nil, []}
  def check(health) when not is_map(health), do: {nil, ["health: must be an object"]}

  def check(health) do
    {out, errors} =
      Enum.reduce(Enum.sort(health), {%{}, []}, fn {dimension, t}, {out, errors} ->
        at = "health.#{dimension}"
        metric_name = if is_map(t), do: t["metric"]
        metric = is_binary(metric_name) && @metrics[metric_name]

        cond do
          dimension not in @dimensions ->
            {out, ["#{at}: not a health dimension; use #{Enum.join(@dimensions, ", ")}" | errors]}

          !metric ->
            {out, ["#{at}.metric: \"#{metric_name}\" is not in the metric catalogue" | errors]}

          elem(metric, 0) != dimension ->
            {out, ["#{at}.metric: #{metric_name} measures #{elem(metric, 0)}, not #{dimension}" | errors]}

          not is_number(t["green"]) or not is_number(t["amber"]) ->
            {out, ["#{at}: green and amber must be numbers" | errors]}

          (elem(metric, 1) == "higher" and t["green"] < t["amber"]) or (elem(metric, 1) == "lower" and t["green"] > t["amber"]) ->
            better = elem(metric, 1)
            bound = if better == "higher", do: "at least", else: "at most"
            {out, ["#{at}: #{better} is better for #{metric_name}, so green must be #{bound} amber" | errors]}

          true ->
            {Map.put(out, dimension, %{metric: metric_name, green: t["green"], amber: t["amber"]}), errors}
        end
      end)

    missing = for d <- @dimensions, not Map.has_key?(health, d), do: "health: no threshold for #{d}"
    {out, Enum.reverse(errors) ++ missing}
  end

  @doc "Every transition the journey can make, as analytics records it: sorted {from, event, to}."
  def transitions(journey) do
    start = for to <- rests_in(journey, journey.initial, MapSet.new()), do: {nil, "start", to}

    own =
      for {name, s} <- journey.states, not s.final, s.always == nil,
          {event, target} <- state_targets(journey, s),
          target != nil,
          to <- rests_in(journey, target, MapSet.new()),
          do: {name, event, to}

    (start ++ own) |> Enum.uniq() |> Enum.sort_by(fn {from, event, to} -> {from || "", event, to} end)
  end

  defp state_targets(journey, s) do
    on = Enum.flat_map(s.on, fn {event, t} -> [{event, t.target}, {event, t.on_error}] end)

    any =
      for {event, t} <- journey.any_events, s.call == nil, not Map.has_key?(s.on, event), target <- [t.target, t.on_error], do: {event, target}

    timers = for t <- journey.timers, not Map.has_key?(s.on, t.event), do: {t.event, t.target}
    returns = for {outcome, t} <- (s.call && s.call.on) || %{}, do: {"return:#{outcome}", t.target}
    on ++ any ++ timers ++ returns
  end

  defp rests_in(journey, name, seen) do
    case journey.states[name] && journey.states[name].always do
      nil ->
        # A state whose providers fail sends the instance on to its onLoadError state instead, and
        # one whose journey cannot start, to its call's onError.
        s = journey.states[name]
        Enum.filter([name, s && s.on_load_error, s && s.call && s.call.on_error], & &1)

      always ->
        if MapSet.member?(seen, name),
          do: [],
          else: Enum.flat_map(always, &rests_in(journey, &1.target, MapSet.put(seen, name)))
    end
  end

  @doc """
  The transitions in analytics events from test runs, as {journey, version, {from, event, to}}.
  Anything that is not an analytics event is skipped.
  """
  def coverage_of(events) do
    for event <- events, edge = edge(event), edge != nil, do: edge
  end

  defp edge(%{"journey" => j, "journeyVersion" => v, "event" => e, "to" => to} = ev)
       when is_binary(j) and is_integer(v) and is_binary(e) and is_binary(to) do
    from = ev["from"]
    if is_nil(from) or is_binary(from), do: {j, v, {from, e, to}}
  end

  defp edge(_), do: nil

  @doc """
  The report, as the JSON the contract describes. `released` has each candidate beside its
  journey's current version, with the share it has had: `{journey, release}`.
  """
  def report(journeys, rows, coverage, now, days, min_sample, released \\ []) do
    since = now - round(days * 86_400_000)

    in_period =
      Enum.filter(rows, fn r ->
        at = parse_ms(r.created_at)
        at >= since and at <= now
      end)

    report =
      journeys
      |> Enum.sort_by(& &1.id)
      |> Enum.map(&journey_report(&1, in_period, coverage, min_sample, released))

    %{
      "since" => iso(since),
      "until" => iso(now),
      "days" => days,
      "minSample" => min_sample,
      "coverageEvents" => length(coverage),
      "journeys" => report
    }
  end

  defp journey_report(journey, rows, coverage, min_sample, released) do
    own = Enum.filter(rows, &(&1.journey == journey.id))
    candidate = Enum.find(released, fn {c, _release} -> c.id == journey.id end)

    Map.merge(measure(journey, own, journey.health, coverage, min_sample), %{
      "id" => journey.id,
      "name" => journey.name,
      "version" => journey.version,
      "tier" => journey.tier,
      "release" => candidate && compare(journey, candidate, own, coverage, min_sample)
    })
  end

  # The current version and its candidate side by side, over the instances started since the candidate
  # first got a share, so both are measured over the same time and against the same thresholds.
  defp compare(current, {candidate, release}, rows, coverage, min_sample) do
    since = release.changes |> Enum.filter(&(&1.share > 0)) |> List.last() |> then(&(&1 && &1.at))
    own = if since, do: Enum.filter(rows, &(parse_ms(&1.created_at) >= parse_ms(since))), else: []

    versions =
      for j <- [current, candidate] do
        own |> Enum.filter(&(&1.version == j.version)) |> then(&measure(j, &1, current.health, coverage, min_sample)) |> Map.put("version", j.version)
      end

    %{"candidate" => candidate.version, "share" => release.share, "since" => since, "versions" => versions}
  end

  # One version's transitions and coverage, and the instances given, rated against the thresholds given.
  defp measure(journey, own, health, coverage, min_sample) do
    # An instance that ended without success after the app could not draw one of its steps is left
    # behind by the app, not the journey: it is reported apart, and not rated.
    shown = Enum.filter(own, &(&1.fallbacks > 0))
    stranded? = &(&1.fallbacks > 0 and &1.final and &1.outcome != "success")
    stranded = Enum.filter(shown, stranded?)
    finished = own |> Enum.reject(stranded?) |> Enum.filter(& &1.final)
    succeeded = Enum.filter(finished, &(&1.outcome == "success"))
    # Time spent on a fallback step, waiting for the app to update, is not the journey's.
    minutes = Enum.map(succeeded, &((parse_ms(&1.updated_at) - parse_ms(&1.created_at) - &1.fallback_ms) / 60_000))

    all = transitions(journey)
    seen = for {j, v, edge} <- coverage, j == journey.id, v == journey.version, into: MapSet.new(), do: edge
    covered = MapSet.size(seen) > 0
    tested = Enum.count(all, &MapSet.member?(seen, &1))

    measured = %{
      "effectiveness" =>
        {if(finished != [], do: length(succeeded) / length(finished)),
         %{"started" => length(own), "finished" => length(finished), "succeeded" => length(succeeded)}, true},
      "efficiency" => {median(minutes), %{"succeeded" => length(minutes)}, true},
      "satisfaction" => {nil, %{}, false},
      "coverage" => {if(covered, do: tested / length(all)), %{"tested" => tested, "total" => length(all)}, false},
      "inclusion" => {nil, %{}, false}
    }

    dimensions =
      for dimension <- @dimensions do
        t = health && health[dimension]
        better = t && elem(@metrics[t.metric], 1)
        {value, counts, sampled} = measured[dimension]

        status =
          cond do
            t == nil or value == nil -> "no data"
            sampled and length(finished) < min_sample -> "too few"
            true -> rate(value, better, t)
          end

        %{
          "dimension" => dimension,
          "metric" => t && t.metric,
          "better" => better,
          "green" => t && t.green,
          "amber" => t && t.amber,
          "value" => value,
          "status" => status,
          "counts" => counts
        }
      end

    ratings = dimensions |> Enum.map(& &1["status"]) |> Enum.filter(&(&1 in @ratings))
    overall = if ratings == [], do: "no data", else: Enum.max_by(ratings, &Enum.find_index(@ratings, fn r -> r == &1 end))

    untested =
      if covered,
        do: for({from, event, to} <- all, not MapSet.member?(seen, {from, event, to}), do: %{"from" => from, "event" => event, "to" => to}),
        else: []

    channels =
      own
      |> Enum.group_by(& &1.channel)
      |> Enum.map(fn {channel, rs} ->
        done = rs |> Enum.reject(stranded?) |> Enum.filter(& &1.final)

        %{
          "channel" => channel,
          "started" => length(rs),
          "finished" => length(done),
          "succeeded" => Enum.count(done, &(&1.outcome == "success"))
        }
      end)
      |> Enum.sort_by(&{-&1["started"], &1["channel"]})

    %{
      "overall" => overall,
      "rated" => length(ratings),
      "dimensions" => dimensions,
      "untested" => untested,
      "channels" => channels,
      "fallbacks" => %{"instances" => length(shown), "stranded" => length(stranded)}
    }
  end

  defp rate(value, "higher", t),
    do: if(value >= t.green, do: "green", else: if(value >= t.amber, do: "amber", else: "red"))

  defp rate(value, "lower", t),
    do: if(value <= t.green, do: "green", else: if(value <= t.amber, do: "amber", else: "red"))

  defp median([]), do: nil

  defp median(values) do
    sorted = Enum.sort(values)
    n = length(sorted)
    mid = div(n, 2)
    if rem(n, 2) == 1, do: Enum.at(sorted, mid), else: (Enum.at(sorted, mid - 1) + Enum.at(sorted, mid)) / 2
  end

  defp parse_ms(iso) do
    {:ok, dt, _} = DateTime.from_iso8601(iso)
    DateTime.to_unix(dt, :millisecond)
  end

  defp iso(ms), do: ms |> DateTime.from_unix!(:millisecond) |> DateTime.to_iso8601()

  # The dashboard as a plain HTML page: one table, a row per journey and dimension.
  def html(r) do
    rows = Enum.map_join(r["journeys"], "\n", &journey_rows/1)

    """
    <!doctype html>
    <html lang="en">
    <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Journey health</title>
    <style>
    body { font: 15px/1.5 system-ui, sans-serif; margin: 2rem; color: #1a1d23; }
    table { border-collapse: collapse; width: 100%; }
    th, td { text-align: left; padding: 0.35rem 0.6rem; border-bottom: 1px solid #d3d8df; vertical-align: top; }
    thead th { border-bottom: 2px solid #7b8494; }
    tr.journey th, tr.journey td { padding-top: 1.2rem; font-size: 1.05rem; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
    small, .no-data, .too-few { color: #525a68; }
    .green { color: #11663a; font-weight: 600; }
    .amber { color: #8a5300; font-weight: 600; }
    .red { color: #b3261e; font-weight: 600; }
    </style>
    </head>
    <body>
    <h1>Journey health</h1>
    <p>#{String.slice(r["since"], 0, 10)} to #{String.slice(r["until"], 0, 10)} (#{num(r["days"])} days). Effectiveness and efficiency need #{r["minSample"]} finished instances. Coverage from #{r["coverageEvents"]} test events.</p>
    <table>
    <thead><tr><th scope="col">Journey</th><th scope="col">Dimension</th><th scope="col">Metric</th><th scope="col" class="num">Value</th><th scope="col">Thresholds</th><th scope="col">Counts</th><th scope="col">Status</th></tr></thead>
    #{rows}
    </table>
    </body>
    </html>
    """
  end

  defp journey_rows(j) do
    tier = if j["tier"], do: " · #{esc(j["tier"])}", else: ""
    release = j["release"]

    versions =
      for v <- (release && release["versions"]) || [] do
        what = if v["version"] == release["candidate"], do: "candidate, #{num(release["share"])} % of new instances", else: "current"
        since = if release["since"], do: ", since #{String.slice(release["since"], 0, 10)}", else: ", not released yet"
        section("#{esc(j["id"])} v#{v["version"]} <small>#{what}#{since}</small>", v)
      end

    Enum.join([section("#{esc(j["id"])} #{esc(j["name"])} <small>v#{j["version"]}#{tier}</small>", j) | versions], "\n")
  end

  defp section(title, j) do
    head =
      ~s(<tr class="journey"><th scope="rowgroup" colspan="6">#{title}</th>) <>
        ~s(<td class="#{css(j["overall"])}">#{j["overall"]} <small>\(#{j["rated"]} of 5 rated\)</small></td></tr>)

    dims =
      Enum.map_join(j["dimensions"], "\n", fn d ->
        op = if d["better"] == "higher", do: "≥", else: "≤"
        threshold = if d["green"] == nil, do: "", else: "green #{op} #{num(d["green"])}, amber #{op} #{num(d["amber"])}"
        counts = d["counts"] |> Enum.sort() |> Enum.map_join(", ", fn {k, v} -> "#{k} #{v}" end)
        value = if d["value"] == nil, do: "–", else: num(d["value"])

        ~s(<tr><td></td><td>#{d["dimension"]}</td><td><code>#{esc(d["metric"] || "")}</code></td><td class="num">#{value}</td><td>#{threshold}</td><td>#{counts}</td><td class="#{css(d["status"])}">#{d["status"]}</td></tr>)
      end)

    untested =
      if j["untested"] == [],
        do: "",
        else:
          ~s(<tr><td></td><td colspan="6">Untested: ) <>
            Enum.map_join(j["untested"], ", ", fn e -> "<code>#{esc(e["from"] || "(start)")} —#{esc(e["event"])}→ #{esc(e["to"])}</code>" end) <>
            "</td></tr>"

    channels =
      if j["channels"] == [],
        do: "",
        else:
          ~s(<tr><td></td><td colspan="6">By channel: ) <>
            Enum.map_join(j["channels"], "; ", fn c ->
              "#{esc(c["channel"])} #{c["started"]} started, #{c["finished"]} finished, #{c["succeeded"]} succeeded"
            end) <> "</td></tr>"

    fallbacks =
      if j["fallbacks"]["instances"] == 0,
        do: "",
        else:
          ~s(<tr><td></td><td colspan="6">Fallbacks: #{j["fallbacks"]["instances"]} shown a step the app could not draw, ) <>
            "#{j["fallbacks"]["stranded"]} of them ended without success and are not rated</td></tr>"

    "<tbody>\n#{head}\n#{dims}\n#{untested}#{channels}#{fallbacks}\n</tbody>"
  end

  defp css(status), do: String.replace(status, " ", "-")

  defp num(n) when is_integer(n), do: Integer.to_string(n)
  defp num(n) when is_float(n) and n == trunc(n), do: Integer.to_string(trunc(n))
  defp num(n), do: :erlang.float_to_binary(n * 1.0, decimals: 2)

  defp esc(s),
    do:
      s
      |> to_string()
      |> String.replace("&", "&amp;")
      |> String.replace("<", "&lt;")
      |> String.replace(">", "&gt;")
      |> String.replace("\"", "&quot;")
      |> String.replace("'", "&#39;")
end
