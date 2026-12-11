defmodule JourneyAtlas.Copy do
  @moduledoc "The copy catalog: locale negotiation, lookup with channel variants, and view resolution."
  alias JourneyAtlas.{Icu, Schemas, Util}

  @doc """
  Merges copy catalogs in order, a later one's key replacing an earlier one's, and parses every
  message once. Returns {catalog, errors}.
  """
  def new(catalogs) do
    Enum.reduce(catalogs, {%{}, []}, fn json, {catalog, errors} ->
      json
      |> Enum.reduce({catalog, errors}, fn {key, entry}, {catalog, errors} ->
        {locales, errors} =
          entry
          |> Map.delete("variants")
          |> parse_all("copy #{key}", errors)

        {variants, errors} =
          Enum.reduce(Map.get(entry, "variants", %{}), {%{}, errors}, fn {channel, by_locale}, {acc, errors} ->
            {parsed, errors} = parse_all(by_locale, "copy #{key}.variants.#{channel}", errors)
            {Map.put(acc, channel, parsed), errors}
          end)

        {Map.put(catalog, key, %{locales: locales, variants: variants}), errors}
      end)
    end)
    |> then(fn {catalog, errors} -> {catalog, Enum.reverse(errors)} end)
  end

  defp parse_all(by_locale, label, errors) do
    Enum.reduce(by_locale, {%{}, errors}, fn {locale, text}, {acc, errors} ->
      case Icu.parse(text) do
        {:ok, nodes} -> {Map.put(acc, locale, nodes), errors}
        {:error, message} -> {acc, ["#{label}.#{locale}: #{message}" | errors]}
      end
    end)
  end

  def has?(catalog, key), do: Map.has_key?(catalog, key)

  def has_locale?(catalog, key, locale), do: get_in(catalog, [key, :locales, locale]) != nil

  def parse_accept_language(nil), do: []

  def parse_accept_language(header) do
    header
    |> String.split(",")
    |> Enum.with_index()
    |> Enum.map(fn {part, index} ->
      [tag | params] = part |> String.split(";") |> Enum.map(&String.trim/1)

      q =
        Enum.reduce(params, 1.0, fn param, q ->
          case String.split(param, "=", parts: 2) do
            [k, v] -> if String.trim(k) == "q", do: parse_q(String.trim(v)), else: q
            _ -> q
          end
        end)

      {String.downcase(tag), q, index}
    end)
    |> Enum.filter(fn {tag, q, _} -> tag != "" and tag != "*" and q > 0 end)
    |> Enum.sort_by(fn {_, q, index} -> {-q, index} end)
    |> Enum.map(&elem(&1, 0))
  end

  defp parse_q(v) do
    case Float.parse(v) do
      {q, ""} -> q
      _ -> 0.0
    end
  end

  def negotiate(header, supported, default_locale) do
    lower = Map.new(supported, &{String.downcase(&1), &1})

    Enum.find_value(parse_accept_language(header), fn tag ->
      Map.get(lower, tag) || Map.get(lower, tag |> String.split("-") |> hd())
    end) || if(default_locale in supported, do: default_locale, else: hd(supported))
  end

  def text(catalog, %{"key" => key} = ref, opts) do
    entry = Map.get(catalog, key)

    nodes =
      entry &&
        (get_in(entry, [:variants, opts.channel, opts.locale]) || entry.locales[opts.locale] ||
           entry.locales[opts.default_locale])

    if nodes do
      args = Map.new(Map.get(ref, "args", %{}), fn {name, path} -> {name, Util.get_path(opts.context, path)} end)
      Icu.format(nodes, args)
    else
      key
    end
  end

  @doc "Returns the view with every text prop replaced by its resolved copy."
  def resolve_view(node, catalog, schemas, opts) do
    schema = Schemas.get(schemas, node["component"])

    resolved = %{"component" => node["component"]}

    resolved =
      if props = node["props"] do
        Map.put(
          resolved,
          "props",
          Map.new(props, fn {name, value} ->
            spec = schema["props"][name]

            cond do
              spec["type"] == "text" -> {name, text(catalog, value, opts)}
              spec["component"] -> {name, resolve_view(value, catalog, schemas, opts)}
              true -> {name, value}
            end
          end)
        )
      else
        resolved
      end

    if children = node["children"] do
      Map.put(resolved, "children", Enum.map(children, &resolve_view(&1, catalog, schemas, opts)))
    else
      resolved
    end
  end
end
