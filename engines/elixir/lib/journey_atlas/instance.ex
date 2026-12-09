defmodule JourneyAtlas.Instance do
  @moduledoc """
  One `gen_statem` process per active journey instance. The process state is the journey state,
  events are applied one at a time, and every transition is saved before the reply. A process
  stops once its journey finishes, or after a minute without events; it is started again on
  demand from the database.
  """
  @behaviour :gen_statem
  alias JourneyAtlas.{Engine, Store}

  @idle_ms 60_000

  def child_spec(id),
    do: %{id: {__MODULE__, id}, start: {__MODULE__, :start_link, [id]}, restart: :temporary}

  def start_link(id), do: :gen_statem.start_link(via(id), __MODULE__, id, [])

  defp via(id), do: {:via, Registry, {JourneyAtlas.InstanceRegistry, id}}

  @doc "Sends a request to the instance's process, starting it if needed."
  def call(id, request, attempts \\ 2) do
    with {:ok, pid} <- ensure_started(id) do
      try do
        :gen_statem.call(pid, request)
      catch
        # The process stopped for idleness between lookup and call; start it again.
        :exit, {reason, _} when reason in [:noproc, :normal] and attempts > 1 -> call(id, request, attempts - 1)
      end
    end
  end

  defp ensure_started(id) do
    case Registry.lookup(JourneyAtlas.InstanceRegistry, id) do
      [{pid, _}] ->
        {:ok, pid}

      [] ->
        case DynamicSupervisor.start_child(JourneyAtlas.InstanceSupervisor, {__MODULE__, id}) do
          {:ok, pid} -> {:ok, pid}
          {:error, {:already_started, pid}} -> {:ok, pid}
          {:error, reason} -> {:error, reason}
        end
    end
  end

  @impl true
  def callback_mode, do: :handle_event_function

  @impl true
  def init(id) do
    case Store.get(id) do
      nil -> {:stop, :not_found}
      instance -> {:ok, instance.state, instance, [idle()]}
    end
  end

  @impl true
  def handle_event({:call, from}, {:fire, event, body, opts}, _state, instance) do
    case Engine.apply_event(instance, event, body, opts) do
      {:ok, updated} -> reply(updated, from, {:ok, updated})
      {:precondition_failed, current} -> reply(current, from, {:precondition_failed, current})
      {:error, problem} -> reply(instance, from, {:error, problem})
    end
  end

  def handle_event({:call, from}, :timer, _state, instance) do
    case Engine.fire_timer(instance) do
      {:ok, updated} -> reply(updated, from, :fired)
      :noop -> reply(instance, from, :noop)
    end
  end

  def handle_event(:timeout, :idle, _state, _instance), do: {:stop, :normal}

  # A finished journey takes no more events, so its process replies and stops.
  defp reply(%{final: true}, from, answer), do: {:stop_and_reply, :normal, [{:reply, from, answer}]}
  defp reply(instance, from, answer), do: {:next_state, instance.state, instance, [{:reply, from, answer}, idle()]}

  defp idle, do: {:timeout, @idle_ms, :idle}
end
