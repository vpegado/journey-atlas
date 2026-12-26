defmodule JourneyAtlas.Marks do
  @moduledoc """
  Which context values are personal or sensitive, as a journey's `data` marks them, and what a
  step's answer leaves out because of it. See "Personal and sensitive data" in engines/README.md.
  """
  alias JourneyAtlas.Util

  @rank %{"personal" => 1, "sensitive" => 2}

  @doc "A journey's marks, as `{path, level}`, and their errors. A mark covers everything inside its path."
  def check(raw, context_keys)
  def check(:none, _context_keys), do: {[], []}

  def check(raw, context_keys) when is_map(raw) do
    {marks, errors} =
      Enum.reduce(Enum.sort(raw), {[], []}, fn {path, level}, {marks, errors} ->
        cond do
          not (is_binary(level) and Map.has_key?(@rank, level)) -> {marks, errors ++ ["data: \"#{path}\" must be \"personal\" or \"sensitive\""]}
          "" in String.split(path, ".") -> {marks, errors ++ ["data: \"#{path}\" is not a context path"]}
          first(path) not in context_keys -> {marks, errors ++ ["data: \"#{path}\" is not in this journey's context"]}
          true -> {marks ++ [{path, level}], errors}
        end
      end)

    contradictions =
      for {path, "personal"} <- marks,
          {outer, "sensitive"} <- marks,
          inside?(path, outer),
          do: "data: \"#{path}\" is personal, but it is inside \"#{outer}\", which is sensitive"

    {marks, errors ++ contradictions}
  end

  def check(_raw, _context_keys), do: {[], ["data must map context paths to \"personal\" or \"sensitive\""]}

  @doc """
  What a step with this view leaves out of the context it answers with: the sensitive values the
  view does not name, as `{path, except}` with the paths inside it that the view does name.
  """
  def withheld_by(marks, view, context_keys) do
    used = view |> paths_in(context_keys) |> Enum.uniq()

    for {path, "sensitive"} <- marks, not Enum.any?(used, &inside?(path, &1)) do
      {path, Enum.filter(used, &inside?(&1, path))}
    end
  end

  # The context paths a view names. Component schemas do not say which props are paths, so every
  # string that could be one counts: at worst, a value is sent that the step does not show.
  defp paths_in(value, keys) when is_binary(value), do: if(first(value) in keys, do: [value], else: [])
  defp paths_in(value, keys) when is_list(value), do: Enum.flat_map(value, &paths_in(&1, keys))

  defp paths_in(%{"component" => component} = node, keys) when is_binary(component) do
    paths_in(Map.values(node["props"] || %{}), keys) ++ paths_in(node["children"] || [], keys)
  end

  # Copy is resolved by the engine, so what its arguments name is in the text already.
  defp paths_in(_value, _keys), do: []

  @doc "The context without what is withheld."
  def withhold(context, withheld) do
    Enum.reduce(withheld, context, fn {path, except}, out ->
      Enum.reduce(except, remove(out, String.split(path, ".")), fn kept, out ->
        case Util.get_path(context, kept) do
          nil -> out
          value -> Util.set_path(out, kept, value)
        end
      end)
    end)
  end

  @doc "The context without any marked value, as a redacted instance keeps it."
  def redacted(context, marks), do: withhold(context, for({path, _level} <- marks, do: {path, []}))

  # A path that leads into a list or a plain value removes all of it, since the mark is about something in there.
  defp remove(map, [key | rest]) do
    case map do
      %{^key => value} when rest != [] and is_map(value) -> Map.put(map, key, remove(value, rest))
      _ -> Map.delete(map, key)
    end
  end

  @doc """
  Values a journey copies to another, `to => from`, whose mark would be lost on the way: each must
  be marked at least as strictly where it arrives.
  """
  def lost(mapping, from, to, receiver) do
    for {target, source} <- Enum.sort(mapping),
        {path, level} <- Enum.sort(needed(target, source, from)),
        not Enum.any?(to, fn {p, l} -> @rank[l] >= @rank[level] and inside?(path, p) end),
        do: "\"#{path}\" gets a value marked #{level}, so #{receiver} must mark it #{level} too"
  end

  defp needed(target, source, marks) do
    Enum.reduce(marks, %{}, fn {path, level}, needed ->
      arrives =
        cond do
          inside?(source, path) -> target
          inside?(path, source) -> target <> String.replace_prefix(path, source, "")
          true -> nil
        end

      if arrives, do: Map.update(needed, arrives, level, &Enum.max_by([&1, level], fn l -> @rank[l] end)), else: needed
    end)
  end

  defp inside?(path, outer), do: path == outer or String.starts_with?(path, outer <> ".")
  defp first(path), do: hd(String.split(path, "."))
end
