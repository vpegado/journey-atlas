defmodule JourneyAtlas.Icu do
  @moduledoc """
  A subset of ICU MessageFormat: `{name}`, `{name, plural, =N {..} one {..} other {..}}` with `#`,
  and `{name, select, a {..} other {..}}`. Apostrophes are literal. See engines/README.md.
  """

  def parse(text) do
    case nodes(String.to_charlist(text), false, [], []) do
      {nodes, []} -> {:ok, nodes}
      {_, [c | _]} -> {:error, "unexpected \"#{<<c::utf8>>}\""}
    end
  catch
    {:icu_error, message} -> {:error, message}
  end

  defp nodes([], _plural, acc, lit), do: {Enum.reverse(flush(acc, lit)), []}
  defp nodes([?} | _] = rest, _plural, acc, lit), do: {Enum.reverse(flush(acc, lit)), rest}

  defp nodes([?{ | _] = chars, plural, acc, lit) do
    {arg, rest} = argument(chars)
    nodes(rest, plural, [arg | flush(acc, lit)], [])
  end

  defp nodes([?# | rest], true, acc, lit), do: nodes(rest, true, [:pound | flush(acc, lit)], [])
  defp nodes([c | rest], plural, acc, lit), do: nodes(rest, plural, acc, [c | lit])

  defp flush(acc, []), do: acc
  defp flush(acc, lit), do: [lit |> Enum.reverse() |> List.to_string() | acc]

  defp argument([?{ | rest]) do
    {name, rest} = word(rest)

    case skip_ws(rest) do
      [?} | rest] ->
        {{:arg, name}, rest}

      [?, | rest] ->
        {kind, rest} = word(rest)

        kind =
          case kind do
            "plural" -> :plural
            "select" -> :select
            other -> throw({:icu_error, "unsupported argument type \"#{other}\""})
          end

        {cases, rest} = cases(expect(rest, ?,), kind == :plural, %{})

        unless Map.has_key?(cases, "other"),
          do: throw({:icu_error, "#{kind} \"#{name}\" needs an \"other\" case"})

        {{kind, name, cases}, rest}

      _ ->
        throw({:icu_error, "expected \"}\" or \",\" after \"#{name}\""})
    end
  end

  defp cases(chars, plural, acc) do
    case skip_ws(chars) do
      [?} | rest] ->
        {acc, rest}

      [] ->
        throw({:icu_error, "unclosed argument"})

      chars ->
        {selector, rest} = word(chars)
        {body, rest} = nodes(expect(rest, ?{), plural, [], [])
        cases(expect(rest, ?}), plural, Map.put(acc, selector, body))
    end
  end

  defp word(chars) do
    {w, rest} = chars |> skip_ws() |> Enum.split_while(&(&1 not in [?\s, ?\t, ?\n, ?\r, ?{, ?}, ?,]))
    if w == [], do: throw({:icu_error, "expected a name"})
    {List.to_string(w), rest}
  end

  defp expect(chars, c) do
    case skip_ws(chars) do
      [^c | rest] -> rest
      _ -> throw({:icu_error, "expected \"#{<<c::utf8>>}\""})
    end
  end

  defp skip_ws(chars), do: Enum.drop_while(chars, &(&1 in [?\s, ?\t, ?\n, ?\r]))

  def format(nodes, args, pound \\ nil), do: Enum.map_join(nodes, &fmt(&1, args, pound))

  defp fmt(text, _args, _pound) when is_binary(text), do: text
  defp fmt(:pound, _args, n), do: value(n)

  defp fmt({:arg, name}, args, _pound) do
    case Map.get(args, name) do
      nil -> "{#{name}}"
      v -> value(v)
    end
  end

  defp fmt({:select, name, cases}, args, pound) do
    case Map.get(args, name) do
      nil -> "{#{name}}"
      v -> format(Map.get(cases, value(v), cases["other"]), args, pound)
    end
  end

  defp fmt({:plural, name, cases}, args, _pound) do
    case Map.get(args, name) do
      n when is_number(n) ->
        chosen = cases["=" <> value(n)] || (n == 1 && cases["one"]) || cases["other"]
        format(chosen, args, n)

      _ ->
        "{#{name}}"
    end
  end

  @doc "Formats a value the same way in every engine: integral numbers without a decimal point."
  def value(v) when is_binary(v), do: v
  def value(v) when is_integer(v), do: Integer.to_string(v)
  def value(v) when is_float(v) and v == trunc(v) and abs(v) < 1.0e15, do: Integer.to_string(trunc(v))
  def value(v) when is_float(v), do: Float.to_string(v)
  def value(v) when is_boolean(v), do: to_string(v)
  def value(v), do: JSON.encode!(v)
end
