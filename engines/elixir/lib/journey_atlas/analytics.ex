defmodule JourneyAtlas.Analytics do
  @moduledoc """
  Sends one event per transition where the host asked: to a function, to a file, to standard
  output, or nowhere. A file is opened once by this process, and each event is one unbuffered
  write, so the log is complete as soon as a request has been answered.
  """
  use GenServer

  @doc "`target` is nil, `:stdout`, `{:file, path}` or a function that takes the event as a map."
  def start_link(target), do: GenServer.start_link(__MODULE__, target, name: __MODULE__)

  @doc "Sends one event."
  def write(event) do
    case :persistent_term.get(__MODULE__, nil) do
      nil -> :ok
      :stdout -> IO.write(JSON.encode!(event) <> "\n")
      {:device, device} -> IO.binwrite(device, JSON.encode!(event) <> "\n")
      {:fun, fun} -> fun.(event)
    end
  end

  @impl true
  def init(target) do
    sink =
      case target do
        nil ->
          nil

        :stdout ->
          :stdout

        {:file, path} ->
          File.mkdir_p!(Path.dirname(path))
          {:ok, device} = File.open(path, [:append, :binary])
          {:device, device}

        fun when is_function(fun, 1) ->
          {:fun, fun}
      end

    :persistent_term.put(__MODULE__, sink)
    {:ok, sink}
  end
end
