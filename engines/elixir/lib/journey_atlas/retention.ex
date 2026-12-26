defmodule JourneyAtlas.Retention do
  @moduledoc """
  How long a journey's instances are kept after their last event, and what happens then. See
  "Retention" in engines/README.md.
  """
  alias JourneyAtlas.Util

  @doc """
  A journey's retention and its errors: nil when it has none, and its instances are kept for good,
  or `%{finished: rule, abandoned: rule, keep: keep}`. A rule has `after` in milliseconds and
  `redact`. `keep` is how long a finished instance must be kept after its last event, whoever asks for it to
  be erased, as `%{ms: ms, reason: text}`, or nil.
  """
  def check(:none, _marks), do: {nil, []}

  def check(%{"finished" => finished, "abandoned" => abandoned} = raw, marks) when map_size(raw) == 2 do
    {finished, finished_errors} = rule("finished", finished, marks)
    {abandoned, abandoned_errors} = rule("abandoned", abandoned, marks)
    {keep, keep_errors} = keep(raw["finished"])
    short = keep && finished.after not in [nil, 0] && finished.after < (keep.ms || 0)

    keep_errors =
      if(is_map(raw["abandoned"]) and is_map_key(raw["abandoned"], "keepAtLeast"), do: ["retention.abandoned.keepAtLeast: only finished instances can be kept from erasure"], else: []) ++
        keep_errors ++ if(short, do: ["retention.finished.after: is shorter than retention.finished.keepAtLeast.for"], else: [])

    {%{finished: finished, abandoned: abandoned, keep: keep}, finished_errors ++ abandoned_errors ++ keep_errors}
  end

  def check(_raw, _marks), do: {nil, ["retention must say what happens to \"finished\" and to \"abandoned\" instances"]}

  defp rule(kind, raw, marks) do
    raw = if is_map(raw), do: raw, else: %{}
    ms = Util.parse_duration(raw["after"])

    errors =
      [
        ms in [nil, 0] && "retention.#{kind}.after: \"#{shown(raw["after"])}\" is not a supported ISO 8601 duration above zero",
        raw["do"] not in ["delete", "redact"] && "retention.#{kind}.do: must be \"delete\" or \"redact\"",
        raw["do"] == "redact" and marks == [] && "retention.#{kind}.do: \"redact\" needs \"data\", which marks the values to remove"
      ]
      |> Enum.filter(& &1)

    {%{after: ms, redact: raw["do"] == "redact"}, errors}
  end

  defp keep(%{"keepAtLeast" => raw}) do
    raw = if is_map(raw), do: raw, else: %{}
    ms = Util.parse_duration(raw["for"])
    reason = raw["reason"]

    errors =
      [
        ms in [nil, 0] && "retention.finished.keepAtLeast.for: \"#{shown(raw["for"])}\" is not a supported ISO 8601 duration above zero",
        not (is_binary(reason) and String.trim(reason) != "") && "retention.finished.keepAtLeast.reason: must say why, as text"
      ]
      |> Enum.filter(& &1)

    {%{ms: ms, reason: reason}, errors}
  end

  defp keep(_finished), do: {nil, []}

  defp shown(value), do: if(is_binary(value), do: value, else: inspect(value))
end
