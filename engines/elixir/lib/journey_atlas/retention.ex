defmodule JourneyAtlas.Retention do
  @moduledoc """
  How long a journey's instances are kept after their last event, and what happens then. See
  "Retention" in engines/README.md.
  """
  alias JourneyAtlas.Util

  @doc """
  A journey's retention and its errors: nil when it has none, and its instances are kept for good,
  or `%{finished: rule, abandoned: rule}`, each with `after` in milliseconds and `redact`.
  """
  def check(:none, _marks), do: {nil, []}

  def check(%{"finished" => finished, "abandoned" => abandoned} = raw, marks) when map_size(raw) == 2 do
    {finished, finished_errors} = rule("finished", finished, marks)
    {abandoned, abandoned_errors} = rule("abandoned", abandoned, marks)
    {%{finished: finished, abandoned: abandoned}, finished_errors ++ abandoned_errors}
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

  defp shown(value), do: if(is_binary(value), do: value, else: inspect(value))
end
