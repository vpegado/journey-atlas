defmodule JourneyAtlas.Files do
  @moduledoc """
  Helpers for hosts that keep journeys, component schemas, copy and analytics in files. The engine
  itself takes values, so a host can as well read them from a database, a CMS or a package.
  """

  defp json_files(dir) do
    dir
    |> File.ls!()
    |> Enum.filter(&String.ends_with?(&1, ".json"))
    |> Enum.sort()
    |> Enum.map(&Path.join(dir, &1))
  end

  defp read_json(file) do
    case file |> File.read!() |> JSON.decode() do
      {:ok, value} -> value
      {:error, reason} -> raise ArgumentError, "#{file}: not valid JSON (#{inspect(reason)})"
    end
  end

  @doc "Every `*.json` journey file in the folders, in name order, as {path, definition}."
  def read_journey_dirs(dirs),
    do: for(dir <- dirs, file <- json_files(dir), do: {file, read_json(file)})

  @doc """
  The journey files in the folders, in name order, each as %{"path", "text"}, with its path relative
  to base, such as the repository's root: for the journey editor's `:journey_sources`.
  """
  def read_journey_sources(dirs, base),
    do: read_sources(Enum.flat_map(dirs, &json_files/1), base)

  @doc "Files' text, each with its path relative to base: for the journey editor's `:copy_sources`."
  def read_sources(files, base),
    do:
      Enum.map(files, fn file ->
        %{
          "path" => Path.relative_to(Path.expand(file), Path.expand(base)),
          "text" => File.read!(file)
        }
      end)

  @doc "Every `*.json` file in a folder, in name order: for component schemas."
  def read_json_dir(dir), do: dir |> json_files() |> Enum.map(&read_json/1)

  @doc "Copy catalog files, in the order given, which is the order they are merged in."
  def read_copy_files(files), do: Enum.map(files, &read_json/1)

  @doc "The JSON values in newline-delimited JSON files, such as analytics logs. Missing files and lines that are not JSON are skipped."
  def read_ndjson(files) do
    for file <- files,
        File.exists?(file),
        line <- file |> File.read!() |> String.split("\n"),
        String.trim(line) != "",
        {:ok, value} <- [JSON.decode(line)],
        do: value
  end
end
