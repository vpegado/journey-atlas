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

        downgrade_problems(raw) != [] ->
          {schemas, Enum.reverse(Enum.map(downgrade_problems(raw), &"#{at}: #{&1}")) ++ errors}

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

  @doc """
  Reads `Journey-Components`, such as "Button@1, Form@3", into each name's set of majors. Entries
  without a major are left out; no header is nil.
  """
  def parse_app_components(nil), do: nil

  def parse_app_components(header) do
    if String.trim(header) == "" do
      nil
    else
      header
      |> String.split(",")
      |> Enum.reduce(%{}, fn entry, app ->
        case String.split(String.trim(entry), "@", parts: 2) do
          [name, major] when name != "" ->
            case Integer.parse(major) do
              {m, ""} -> Map.update(app, name, MapSet.new([m]), &MapSet.put(&1, m))
              _ -> app
            end

          _ ->
            app
        end
      end)
    end
  end

  @doc """
  The components of a view, as `Name@major`, that the app does not have: after fitting, a step
  with any of them cannot be drawn there, and is sent as a fallback.
  """
  def missing(node, schemas, app) do
    node |> collect_missing(schemas, app, MapSet.new()) |> Enum.sort()
  end

  defp collect_missing(node, schemas, app, acc) do
    case is_map(node) && get(schemas, node["component"]) do
      schema when is_map(schema) ->
        {name, _} = parse_ref(node["component"])
        has = Map.get(app, name, MapSet.new())
        acc = if MapSet.member?(has, schema["major"]), do: acc, else: MapSet.put(acc, "#{name}@#{schema["major"]}")
        specs = Map.get(schema, "props") || %{}

        acc =
          Enum.reduce(node["props"] || %{}, acc, fn {prop, value}, acc ->
            if specs[prop]["component"] && is_map(value) && is_binary(value["component"]),
              do: collect_missing(value, schemas, app, acc),
              else: acc
          end)

        Enum.reduce(List.wrap(node["children"]), acc, &collect_missing(&1, schemas, app, &2))

      _ ->
        acc
    end
  end

  @doc """
  The view as an app with only `app`'s versions can draw it. Nested components and children come
  first; then each node at a major the app lacks steps down one major at a time with its schema's
  downgrade, until it reaches one the app has, and the result is checked against that version's
  schema. A node that cannot get there, or a component the app does not have at all, stays as it
  is. Copy is resolved afterwards, by the version each node ends up in.
  """
  def fit(node, schemas, app) do
    case get(schemas, node["component"]) do
      nil -> node
      schema -> fit_known(node, schema, schemas, app)
    end
  end

  defp fit_known(node, schema, schemas, app) do
    specs = Map.get(schema, "props") || %{}

    out =
      node
      |> maybe_update("props", fn props ->
        Map.new(props, fn {name, value} ->
          nested = specs[name]["component"] && is_map(value) && is_binary(value["component"])
          {name, if(nested, do: fit(value, schemas, app), else: value)}
        end)
      end)
      |> maybe_update("children", fn children -> Enum.map(children, &fit(&1, schemas, app)) end)

    {name, _} = parse_ref(node["component"])
    has = Map.get(app, name)

    if has == nil or MapSet.member?(has, schema["major"]) do
      out
    else
      case step_down(out, schema, name, has, schemas) do
        nil ->
          out

        down ->
          if validate(down, "view", schemas, empty_found()).errors == [], do: down, else: out
      end
    end
  end

  defp step_down(node, version, name, has, schemas) do
    if MapSet.member?(has, version["major"]) do
      node
    else
      with %{"to" => to} = step <- version["downgrade"],
           older when older != nil <- schemas |> Map.get(name, %{}) |> Map.get(to) do
        step_down(apply_downgrade(node, step, "#{name}@#{to}"), older, name, has, schemas)
      else
        _ -> nil
      end
    end
  end

  defp apply_downgrade(node, step, component) do
    drop = step["drop"] || []
    rename = step["rename"] || %{}
    values = step["values"] || %{}

    %{node | "component" => component}
    |> maybe_update("props", fn props ->
      for {name, value} <- props, name not in drop, into: %{} do
        mapped = if is_binary(value), do: get_in(values, [name, value])
        {Map.get(rename, name, name), mapped || value}
      end
    end)
  end

  defp maybe_update(node, key, fun) do
    case node do
      %{^key => value} when is_map(value) or is_list(value) -> Map.put(node, key, fun.(value))
      _ -> node
    end
  end

  # What is wrong with a schema's downgrade, checked when the schemas load.
  defp downgrade_problems(%{"downgrade" => step} = schema) do
    major = major(schema["version"])
    props = Map.get(schema, "props") || %{}

    cond do
      not is_map(step) ->
        [~s("downgrade" must be an object)]

      Map.has_key?(step, "none") ->
        if is_binary(step["none"]) and step["none"] != "", do: [], else: [~s("downgrade.none" must say why)]

      true ->
        to =
          if step["to"] == major - 1,
            do: [],
            else: [~s("downgrade.to" must be #{major - 1}, the major version before)]

        renames =
          Enum.flat_map(step["rename"] || %{}, fn {from, new} ->
            if(props[from], do: [], else: [~s("downgrade.rename" names "#{from}", which is not a prop)]) ++
              if(is_binary(new) and new != "", do: [], else: [~s("downgrade.rename.#{from}" must be a prop name)])
          end)

        drops =
          Enum.flat_map(step["drop"] || [], fn name ->
            spec = props[name]

            cond do
              spec == nil ->
                [~s("downgrade.drop" names "#{name}", which is not a prop)]

              spec["type"] == "action" or name == "bind" or (spec["type"] == "text" and spec["required"] == true) ->
                [~s("downgrade.drop" cannot drop "#{name}": an action, a bind or required text changes what the person sees or does)]

              true ->
                []
            end
          end)

        mapped =
          Enum.flat_map(step["values"] || %{}, fn {name, map} ->
            case props[name]["enum"] do
              nil ->
                [~s("downgrade.values" names "#{name}", which is not an enum prop)]

              allowed ->
                for value <- Map.keys(map), value not in allowed,
                    do: ~s("downgrade.values.#{name}" maps "#{value}", which #{name} does not take)
            end
          end)

        to ++ renames ++ drops ++ mapped
    end
  end

  defp downgrade_problems(_schema), do: []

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
