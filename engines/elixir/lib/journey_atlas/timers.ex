defmodule JourneyAtlas.Timers do
  @moduledoc """
  Fires durable timers. Deadlines live in the instances table, so timers survive restarts and
  idle processes; this sweeper finds due ones and sends each to its instance's process.
  """
  use GenServer
  require Logger
  alias JourneyAtlas.{Engine, Instance, Store}

  def start_link(poll_ms), do: GenServer.start_link(__MODULE__, poll_ms, name: __MODULE__)

  @impl true
  def init(poll_ms) do
    schedule(poll_ms)
    {:ok, poll_ms}
  end

  @impl true
  def handle_info(:sweep, poll_ms) do
    for id <- Store.due_timers(System.system_time(:millisecond)) do
      try do
        Instance.call(id, :timer)
      catch
        kind, reason -> Logger.error("timer for #{id} failed: #{inspect({kind, reason})}")
      end
    end

    # Callers not yet moved on: a timer above ended the instance they called, or an earlier try
    # failed, as when a provider did or its process stopped in between.
    for id <- Store.ended_calls(), called = Store.get(id), do: Engine.settle_calls(called)

    schedule(poll_ms)
    {:noreply, poll_ms}
  end

  defp schedule(poll_ms), do: Process.send_after(self(), :sweep, poll_ms)
end
