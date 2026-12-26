defmodule JourneyAtlas.Instance do
  @moduledoc """
  One `gen_statem` process per active journey instance. The process state is the journey state,
  events are applied one at a time, and every transition is saved before the reply. A process
  starts with its instance, stops once its journey finishes or after a minute without events, and
  is started again on demand from the database.

  The process also publishes its instance as the value of its entry in the instance registry,
  each time before it replies, so reads of an active instance need neither the database nor the
  process itself, and do not wait behind an event whose side effect is still running. The
  registry removes the entry when the process stops, and reads then go to the database again.
  """
  @behaviour :gen_statem
  alias JourneyAtlas.{Engine, Store}

  @idle_ms 60_000

  def child_spec({id, _instance} = arg),
    do: %{id: {__MODULE__, id}, start: {__MODULE__, :start_link, [arg]}, restart: :temporary}

  def start_link({id, _instance} = arg), do: :gen_statem.start_link(via(id), __MODULE__, arg, [])

  defp via(id), do: {:via, Registry, {JourneyAtlas.InstanceRegistry, id}}

  @doc "Starts the process of an instance that was just created, so it need not be read back."
  def started(instance), do: start(instance.id, instance)

  @doc "The instance as its running process last saved it, or nil when it has no process."
  def lookup(id) do
    case Registry.lookup(JourneyAtlas.InstanceRegistry, id) do
      [{_pid, %{} = instance}] -> instance
      _ -> nil
    end
  end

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

  @doc "Stops the process of an instance that is gone, if it has one on this node, once it is done with what it is doing."
  def forget(id) do
    with [{pid, _}] <- Registry.lookup(JourneyAtlas.InstanceRegistry, id), do: :gen_statem.cast(pid, :forget)
    :ok
  end

  @doc "The ids of the instances that have a process on this node."
  def running, do: Registry.select(JourneyAtlas.InstanceRegistry, [{{:"$1", :_, :_}, [], [:"$1"]}])

  defp ensure_started(id) do
    case Registry.lookup(JourneyAtlas.InstanceRegistry, id) do
      [{pid, _}] ->
        {:ok, pid}

      [] ->
        start(id, nil)
    end
  end

  defp start(id, instance) do
    case DynamicSupervisor.start_child(JourneyAtlas.InstanceSupervisor, {__MODULE__, {id, instance}}) do
      {:ok, pid} -> {:ok, pid}
      {:error, {:already_started, pid}} -> {:ok, pid}
      {:error, reason} -> {:error, reason}
    end
  end

  @impl true
  def callback_mode, do: :handle_event_function

  @impl true
  def init({id, instance}) do
    case instance || Store.get(id) do
      nil -> {:stop, :not_found}
      instance ->
        publish(instance)
        {:ok, instance.state, instance, [idle()]}
    end
  end

  @impl true
  def handle_event({:call, from}, {:fire, event, body, opts}, _state, instance) do
    case Engine.apply_event(instance, event, body, opts) do
      {:ok, updated, session} -> reply(updated, from, {:ok, updated, session}, true)
      {:precondition_failed, current} -> reply(current, from, {:precondition_failed, current})
      # The instance is gone, so its process stops rather than answer for it.
      {:error, %{status: 404} = problem} -> {:stop_and_reply, :normal, [{:reply, from, {:error, problem}}]}
      {:error, problem} -> reply(instance, from, {:error, problem})
    end
  end

  def handle_event(:cast, :forget, _state, _instance), do: {:stop, :normal}

  def handle_event({:call, from}, :leave_call, _state, instance) do
    case Engine.leave_call(instance) do
      {:ok, updated} -> reply(updated, from, {:ok, updated}, true)
      _ -> reply(instance, from, :noop)
    end
  end

  def handle_event({:call, from}, :timer, _state, instance) do
    case Engine.fire_timer(instance) do
      {:ok, updated} -> reply(updated, from, :fired, true)
      :noop -> reply(instance, from, :noop)
    end
  end

  # The journey this instance called has ended: see JourneyAtlas.Engine.settle_calls/1.
  def handle_event({:call, from}, {:return, called}, _state, instance) do
    case Engine.apply_return(instance, called) do
      {:ok, updated} -> reply(updated, from, {:ok, updated}, true)
      {:precondition_failed, current} -> reply(current, from, :noop)
      {:error, problem} -> reply(instance, from, {:error, problem})
      :noop -> reply(instance, from, :noop)
    end
  end

  # A step answered as a fallback, or without one again: see JourneyAtlas.Engine.settle_fallback/4.
  # Here, in the instance's process, so its copy stays current and two answers at once count once.
  def handle_event({:call, from}, {:start_fallback, etag, now, pause}, _state, instance) do
    if instance.etag == etag and Map.get(instance, :fallback_since) == nil and
         Store.start_fallback(instance.id, etag, now, pause) do
      instance = Map.put(instance, :fallback_since, now)

      instance =
        case pause do
          {due, left} -> instance |> Map.put(:timer_due, due) |> Map.put(:timer_left, left)
          nil -> instance
        end

      reply(instance, from, :started)
    else
      reply(instance, from, :ok)
    end
  end

  def handle_event({:call, from}, {:end_fallback, etag, now, due}, _state, instance) do
    since = Map.get(instance, :fallback_since)

    if instance.etag == etag and Store.end_fallback(instance.id, etag, since, now, due) do
      instance = instance |> Map.put(:fallback_since, nil) |> Map.put(:timer_left, nil)
      reply(if(due, do: %{instance | timer_due: due}, else: instance), from, :ok)
    else
      reply(instance, from, :ok)
    end
  end

  def handle_event(:timeout, :idle, _state, _instance), do: {:stop, :normal}

  # A finished journey takes no more events, so its process replies and stops. A saved transition
  # is announced to change streams after it is published, so a client that hears of it reads the
  # new version.
  defp reply(instance, from, answer, announce \\ false) do
    publish(instance)
    if announce, do: JourneyAtlas.Changes.announce(instance.id, instance.etag)

    if instance.final,
      do: {:stop_and_reply, :normal, [{:reply, from, answer}]},
      else: {:next_state, instance.state, instance, [{:reply, from, answer}, idle()]}
  end

  defp publish(instance), do: Registry.update_value(JourneyAtlas.InstanceRegistry, instance.id, fn _ -> instance end)

  defp idle, do: {:timeout, @idle_ms, :idle}
end
