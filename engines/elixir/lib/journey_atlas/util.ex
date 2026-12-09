defmodule JourneyAtlas.Util do
  @moduledoc "Dotted context paths, deep merge and ISO 8601 durations."

  def get_path(obj, path) do
    path
    |> String.split(".")
    |> Enum.reduce_while(obj, fn part, acc ->
      if is_map(acc), do: {:cont, Map.get(acc, part)}, else: {:halt, nil}
    end)
  end

  def set_path(obj, path, value), do: do_set(obj, String.split(path, "."), value)

  defp do_set(obj, [key], value), do: Map.put(obj, key, value)

  defp do_set(obj, [key | rest], value) do
    child =
      case Map.get(obj, key) do
        m when is_map(m) -> m
        _ -> %{}
      end

    Map.put(obj, key, do_set(child, rest, value))
  end

  @doc "Objects merge key by key; anything else, lists included, replaces."
  def deep_merge(a, b) when is_map(a) and is_map(b), do: Map.merge(a, b, fn _k, x, y -> deep_merge(x, y) end)
  def deep_merge(_a, b), do: b

  def blank?(nil), do: true
  def blank?([]), do: true
  def blank?(s) when is_binary(s), do: String.trim(s) == ""
  def blank?(_), do: false

  @duration ~r/^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/

  @doc """
  ISO 8601 durations made of weeks, days, hours, minutes and seconds, in milliseconds.
  Months and years are refused because their length depends on the calendar.
  """
  def parse_duration(text) when is_binary(text) and text != "P" do
    if String.ends_with?(text, "T") do
      nil
    else
      case Regex.run(@duration, text, capture: :all_but_first) do
        nil ->
          nil

        parts ->
          [w, d, h, m, s] = parts |> pad(5) |> Enum.map(&number/1)
          round(((((w * 7 + d) * 24 + h) * 60 + m) * 60 + s) * 1000)
      end
    end
  end

  def parse_duration(_), do: nil

  defp pad(list, n), do: list ++ List.duplicate("", n - length(list))
  defp number(""), do: 0
  defp number(s), do: if(String.contains?(s, "."), do: String.to_float(s), else: String.to_integer(s))
end
