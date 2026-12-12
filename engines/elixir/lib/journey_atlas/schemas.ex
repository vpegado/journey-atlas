defmodule JourneyAtlas.Schemas do
  @moduledoc "Component schemas and validation of view trees against them."

  @doc """
  Takes the host design system's component schemas, as their JSON files hold them, with every
  major version of a component that is kept. Returns {schemas, errors}, where schemas maps each
  name to its versions by major, and errors lists the schemas that could not be used.
  """
  def new(list) do
    list
    |> Enum.with_index()
    |> Enum.reduce({%{}, []}, fn {raw, i}, {schemas, errors} ->
      name = is_map(raw) && raw["component"]
      at = if is_binary(name), do: "component schema \"#{name}\"", else: "component schema ##{i}"

      cond do
        not is_binary(name) or name == "" ->
          {schemas, ["#{at}: needs a \"component\" name" | errors]}

        major(raw["version"]) == nil ->
          {schemas, ["#{at}: \"version\" must be a semantic version, such as \"1.2.0\"" | errors]}

        Map.has_key?(Map.get(schemas, name, %{}), major(raw["version"])) ->
          {schemas, ["#{at}: version #{major(raw["version"])} is defined twice" | errors]}

        true ->
          m = major(raw["version"])
          {Map.update(schemas, name, %{m => Map.put(raw, "major", m)}, &Map.put(&1, m, Map.put(raw, "major", m))), errors}
      end
    end)
    |> then(fn {schemas, errors} -> {schemas, Enum.reverse(errors)} end)
  end

  defp major(version) when is_binary(version) do
    case version |> String.split(".") |> hd() |> Integer.parse() do
      {n, ""} -> n
      _ -> nil
    end
  end

  defp major(_), do: nil

  def parse_ref(ref) do
    case String.split(ref, "@", parts: 2) do
      [name, major] -> {name, String.to_integer(major)}
      [name] -> {name, nil}
    end
  end

  @doc ~s(Looks up by reference: "Form@3" is that major version, and "Button" the latest one kept.)
  def get(schemas, ref) do
    {name, major} = parse_ref(ref)

    case Map.get(schemas, name) do
      nil -> nil
      majors -> Map.get(majors, major || Enum.max(Map.keys(majors)))
    end
  end

  def empty_found, do: %{errors: [], copy_keys: [], actions: [], inputs: []}

  @doc "Validates a view tree, collecting errors, copy keys, button actions and input fields."
  def validate(node, path, schemas, acc) do
    if is_map(node) and is_binary(node["component"]) do
      acc =
        Enum.reduce(Map.keys(node) -- ["component", "props", "children"], acc, fn key, acc ->
          err(acc, "#{path}: unknown key \"#{key}\"")
        end)

      {name, major} = parse_ref(node["component"])

      case {Map.get(schemas, name), get(schemas, node["component"])} do
        {nil, _} ->
          err(acc, "#{path}: unknown component \"#{name}\"")

        {majors, nil} ->
          kept = majors |> Map.values() |> Enum.sort_by(& &1["major"], :desc) |> Enum.map_join(", ", & &1["version"])
          err(acc, "#{path}: #{name}@#{major} is not available; the versions kept are #{kept}")

        {_, schema} ->
          validate_known(node, name, schema, path, schemas, acc)
      end
    else
      err(acc, "#{path}: must be a component with a \"component\" name")
    end
  end

  defp validate_known(node, name, schema, path, schemas, acc) do
    props = Map.get(node, "props", %{})
    specs = Map.get(schema, "props", %{})

    if is_map(props) do
      acc =
        Enum.reduce(specs, acc, fn {prop, spec}, acc ->
          if spec["required"] && not Map.has_key?(props, prop),
            do: err(acc, "#{path}.props.#{prop}: required by #{name}"),
            else: acc
        end)

      acc =
        Enum.reduce(props, acc, fn {prop, value}, acc ->
          at = "#{path}.props.#{prop}"

          case Map.get(specs, prop) do
            nil -> err(acc, "#{at}: #{name} has no prop \"#{prop}\"")
            spec -> validate_prop(value, spec, at, schemas, acc)
          end
        end)

      acc =
        if schema["input"] && is_binary(props["bind"]) do
          input = %{bind: props["bind"], type: schema["input"]["type"], required: props["required"] == true}
          %{acc | inputs: acc.inputs ++ [input]}
        else
          acc
        end

      validate_children(Map.get(node, "children", []), name, schema, path, schemas, acc)
    else
      err(acc, "#{path}.props: must be an object")
    end
  end

  defp validate_children(children, _name, _schema, path, _schemas, acc) when not is_list(children),
    do: err(acc, "#{path}.children: must be an array")

  defp validate_children(children, name, %{"children" => rules}, path, schemas, acc) do
    allowed = Map.get(rules, "allowed", [])
    min = Map.get(rules, "min", 0)
    max = Map.get(rules, "max")
    acc = if length(children) < min, do: err(acc, "#{path}.children: #{name} needs at least #{min}"), else: acc
    acc = if max && length(children) > max, do: err(acc, "#{path}.children: #{name} takes at most #{max}"), else: acc

    children
    |> Enum.with_index()
    |> Enum.reduce(acc, fn {child, i}, acc ->
      at = "#{path}.children[#{i}]"

      acc =
        with true <- is_map(child) and is_binary(child["component"]),
             {child_name, _} = parse_ref(child["component"]),
             false <- child_name in allowed do
          err(acc, "#{at}: #{name} does not allow #{child_name}")
        else
          _ -> acc
        end

      validate(child, at, schemas, acc)
    end)
  end

  defp validate_children([], _name, _schema, _path, _schemas, acc), do: acc
  defp validate_children(_children, name, _schema, path, _schemas, acc), do: err(acc, "#{path}.children: #{name} takes no children")

  defp validate_prop(value, %{"component" => expected}, at, schemas, acc) do
    if is_map(value) and is_binary(value["component"]) and elem(parse_ref(value["component"]), 0) != expected,
      do: err(acc, "#{at}: must be a #{expected}"),
      else: validate(value, at, schemas, acc)
  end

  defp validate_prop(value, %{"type" => "text"}, at, _schemas, acc) do
    cond do
      not (is_map(value) and is_binary(value["key"])) ->
        err(acc, "#{at}: must be a copy key, such as { \"key\": \"...\" }")

      Map.has_key?(value, "args") and
          not (is_map(value["args"]) and Enum.all?(Map.values(value["args"]), &is_binary/1)) ->
        err(acc, "#{at}.args: must map argument names to context paths")

      true ->
        %{acc | copy_keys: acc.copy_keys ++ [{value["key"], at}]}
    end
  end

  defp validate_prop(value, %{"type" => "action"}, at, _schemas, acc) do
    if is_binary(value),
      do: %{acc | actions: acc.actions ++ [{value, at}]},
      else: err(acc, "#{at}: must be an action name")
  end

  defp validate_prop(value, %{"type" => "string"} = spec, at, _schemas, acc) do
    cond do
      not is_binary(value) -> err(acc, "#{at}: must be a string")
      spec["enum"] && value not in spec["enum"] -> err(acc, "#{at}: must be one of #{Enum.join(spec["enum"], ", ")}")
      true -> acc
    end
  end

  defp validate_prop(value, %{"type" => "boolean"}, at, _schemas, acc),
    do: if(is_boolean(value), do: acc, else: err(acc, "#{at}: must be a boolean"))

  defp validate_prop(value, %{"type" => "number"}, at, _schemas, acc),
    do: if(is_number(value), do: acc, else: err(acc, "#{at}: must be a number"))

  defp validate_prop(value, %{"type" => "array"} = spec, at, _schemas, acc) do
    cond do
      not is_list(value) -> err(acc, "#{at}: must be an array")
      spec["items"] == "string" and not Enum.all?(value, &is_binary/1) -> err(acc, "#{at}: must be an array of strings")
      true -> acc
    end
  end

  defp validate_prop(_value, spec, at, _schemas, acc), do: err(acc, "#{at}: schema uses unknown type \"#{spec["type"]}\"")

  defp err(acc, message), do: %{acc | errors: [message | acc.errors]}
end
