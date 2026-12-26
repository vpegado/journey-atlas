defmodule JourneyAtlas.Timers do
  @moduledoc """
  Fires durable timers. Deadlines live in the instances table, so timers survive restarts and
  idle processes; this sweeper finds due ones and sends each to its instance's process. Every
  `:retention_poll_ms` it also removes what is past its journey's retention.
  """
  use GenServer
  require Logger
  alias JourneyAtlas.{Engine, Instance, Store}

  def start_link(opts), do: GenServer.start_link(__MODULE__, opts, name: __MODULE__)

  @impl true
  def init(opts) do
    schedule(opts.poll_ms)
    {:ok, Map.put(opts, :retain_at, 0)}
  end

  @impl true
  def handle_info(:sweep, state) do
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

    state = retain(state, System.system_time(:millisecond))
    schedule(state.poll_ms)
    {:noreply, state}
  end

  defp retain(%{retain_at: at} = state, now) when now < at, do: state

  defp retain(state, now) do
    more = Engine.retain(state.session_keep_ms)
    %{state | retain_at: if(more, do: 0, else: now + state.retention_poll_ms)}
  rescue
    e ->
      Logger.error("removing what is past its retention failed: #{Exception.message(e)}")
      %{state | retain_at: now + state.retention_poll_ms}
  end

  defp schedule(poll_ms), do: Process.send_after(self(), :sweep, poll_ms)
end
