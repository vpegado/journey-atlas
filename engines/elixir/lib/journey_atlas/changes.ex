defmodule JourneyAtlas.Changes do
  @moduledoc """
  Change streams: `GET /journeys/{id}/instances/{iid}/changes`. A stream's process subscribes to
  its instance in this registry, and the listener passes on each notification on the Postgres
  channel `instance_changes`, which every engine process sends after it saves a transition, as
  `{:instance_changed, id, etag}`. It passes on `session_ended`, sent when a session ends, as
  `:session_ended` to the streams of that session. See "Changes" in engines/README.md.

  The listener listens to those only while a stream is open, as Postgres delivers every notification
  to every listening connection. It always listens to `instance_removed`, sent when an instance is
  deleted or redacted, and stops the process that has the instance in memory. In case one was missed,
  as while the connection was down, it asks the database once a minute.
  """

  @channel "instance_changes"
  @ended_channel "session_ended"
  @removed_channel "instance_removed"

  def channel, do: @channel
  def ended_channel, do: @ended_channel
  def removed_channel, do: @removed_channel

  @doc """
  Subscribes the calling process to changes of an instance, and to the end of the session that
  follows it, which is nil with sessions off. Returns once the listener listens, so
  a version read afterwards is never older than what the process is told later.
  """
  def subscribe(id, session \\ nil) do
    Registry.register(__MODULE__, id, nil)
    if session, do: Registry.register(__MODULE__, {:session, session}, nil)
    GenServer.call(__MODULE__.Listener, {:watch, self()})
  end

  def unsubscribe(id, session \\ nil) do
    Registry.unregister(__MODULE__, id)
    if session, do: Registry.unregister(__MODULE__, {:session, session})
    GenServer.cast(__MODULE__.Listener, {:unwatch, self()})
  end

  @doc "Tells change streams in every engine process on this database that a transition was committed."
  def announce(id, etag), do: GenServer.cast(__MODULE__.Announcer, {:announce, "#{id} #{etag}"})

  defmodule Announcer do
    @moduledoc """
    Sends announcements after their commit, as a statement of their own: a NOTIFY inside the
    transaction would make Postgres commit every notifying transaction one at a time. The
    announcements that arrive while one statement runs go together in the next, so under load
    many transitions share one statement. A failed statement leaves streams to catch up at their
    next keep-alive.
    """
    use GenServer

    def start_link(_), do: GenServer.start_link(__MODULE__, [], name: __MODULE__)

    @impl true
    def init(_), do: {:ok, []}

    # Casts already in the mailbox are taken before :flush, so they join this statement.
    @impl true
    def handle_cast({:announce, payload}, []) do
      send(self(), :flush)
      {:noreply, [payload]}
    end

    def handle_cast({:announce, payload}, pending), do: {:noreply, [payload | pending]}

    @impl true
    def handle_info(:flush, pending) do
      JourneyAtlas.Store.announce(Enum.reverse(pending))
      {:noreply, []}
    end
  end

  defmodule Listener do
    @moduledoc "One connection that listens on the channel while streams are open, and reconnects when it breaks."
    use GenServer
    alias JourneyAtlas.{Changes, Instance, Store}

    @check_ms 60_000

    def start_link(url), do: GenServer.start_link(__MODULE__, url, name: __MODULE__)

    @impl true
    def init(url) do
      {:ok, conn} = Postgrex.Notifications.start_link(JourneyAtlas.Store.connect_opts(url) ++ [auto_reconnect: true])
      {_, _ref} = Postgrex.Notifications.listen(conn, Changes.removed_channel())
      Process.send_after(self(), :check, @check_ms)
      {:ok, %{conn: conn, refs: nil, watched: %{}}}
    end

    @impl true
    def handle_call({:watch, pid}, _from, state) do
      watched = Map.put_new_lazy(state.watched, pid, fn -> Process.monitor(pid) end)
      {:reply, :ok, listen(%{state | watched: watched})}
    end

    @impl true
    def handle_cast({:unwatch, pid}, state) do
      {monitor, watched} = Map.pop(state.watched, pid)
      if monitor, do: Process.demonitor(monitor, [:flush])
      {:noreply, unlisten(%{state | watched: watched})}
    end

    @impl true
    def handle_info({:notification, _pid, _ref, "session_ended", session}, state) do
      Registry.dispatch(Changes, {:session, session}, fn entries ->
        for {pid, _} <- entries, do: send(pid, :session_ended)
      end)

      {:noreply, state}
    end

    def handle_info({:notification, _pid, _ref, "instance_removed", id}, state) do
      Instance.forget(id)
      {:noreply, state}
    end

    def handle_info(:check, state) do
      Process.send_after(self(), :check, @check_ms)
      forget_gone()
      {:noreply, state}
    end

    # The payload is "<instance id> <etag>".
    def handle_info({:notification, _pid, _ref, _channel, payload}, state) do
      with [id, text] <- String.split(payload, " ", parts: 2),
           {etag, ""} <- Integer.parse(text) do
        Registry.dispatch(Changes, id, fn entries ->
          for {pid, _} <- entries, do: send(pid, {:instance_changed, id, etag})
        end)
      end

      {:noreply, state}
    end

    def handle_info({:DOWN, _monitor, :process, pid, _reason}, state),
      do: {:noreply, unlisten(%{state | watched: Map.delete(state.watched, pid)})}

    defp forget_gone do
      with [_ | _] = ids <- Instance.running(), do: Enum.each(Store.gone(ids), &Instance.forget/1)
    rescue
      e ->
        require Logger
        Logger.error("could not look for instances that are gone: #{Exception.message(e)}")
    end

    # {:eventually, ref} while the connection is down: it listens once it is back, and streams
    # catch up on what they missed at their next keep-alive.
    defp listen(%{refs: nil} = state) do
      refs =
        for channel <- [Changes.channel(), Changes.ended_channel()] do
          {_, ref} = Postgrex.Notifications.listen(state.conn, channel)
          ref
        end

      %{state | refs: refs}
    end

    defp listen(state), do: state

    defp unlisten(%{refs: refs, watched: watched} = state) when refs != nil and map_size(watched) == 0 do
      for ref <- refs, do: Postgrex.Notifications.unlisten(state.conn, ref)
      %{state | refs: nil}
    end

    defp unlisten(state), do: state
  end
end
