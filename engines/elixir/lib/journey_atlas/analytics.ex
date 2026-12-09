defmodule JourneyAtlas.Analytics do
  @moduledoc """
  Owns the analytics log, opened once. Events are written through its file process, one write
  each and unbuffered, so the log is complete as soon as a request has been answered.
  """
  use GenServer

  def start_link(path), do: GenServer.start_link(__MODULE__, path, name: __MODULE__)

  @doc "Appends one line to the log, or to standard output when the log is \"-\"."
  def write(line) do
    case :persistent_term.get(__MODULE__, :stdout) do
      :stdout -> IO.write(line)
      device -> IO.binwrite(device, line)
    end
  end

  @impl true
  def init("-"), do: {:ok, nil}

  def init(path) do
    File.mkdir_p!(Path.dirname(path))
    {:ok, device} = File.open(path, [:append, :binary])
    :persistent_term.put(__MODULE__, device)
    {:ok, device}
  end
end
