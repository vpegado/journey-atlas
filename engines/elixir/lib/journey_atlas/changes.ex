defmodule JourneyAtlas.Changes do
  @moduledoc """
  Change streams: `GET /journeys/{id}/instances/{iid}/changes`. A stream's process subscribes to
  its instance in this registry, and the listener passes on each notification on the Postgres
  channel `instance_changes`, which every engine process sends after it saves a transition, as
  `{:instance_changed, id, etag}`. See "Changes" in engines/README.md.

  The listener listens only while a stream is open, as Postgres delivers every notification to
  every listening connection.
  """

  @channel "instance_changes"

  def channel, do: @channel

  @doc """
  Subscribes the calling process to changes of an instance. Returns once the listener listens, so
  a version read afterwards is never older than what the process is told later.
  """
  def subscribe(id) do
    Registry.register(__MODULE__, id, nil)
    GenServer.call(__MODULE__.Listener, {:watch, self()})
  end

  def unsubscribe(id) do
    Registry.unregister(__MODULE__, id)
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
    alias JourneyAtlas.Changes

    def start_link(url), do: GenServer.start_link(__MODULE__, url, name: __MODULE__)

    @impl true
    def init(url) do
      {:ok, conn} = Postgrex.Notifications.start_link(JourneyAtlas.Store.connect_opts(url) ++ [auto_reconnect: true])
      {:ok, %{conn: conn, ref: nil, watched: %{}}}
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

    # The payload is "<instance id> <etag>".
    @impl true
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

    # {:eventually, ref} while the connection is down: it listens once it is back, and streams
    # catch up on what they missed at their next keep-alive.
    defp listen(%{ref: nil} = state) do
      {_, ref} = Postgrex.Notifications.listen(state.conn, Changes.channel())
      %{state | ref: ref}
    end

    defp listen(state), do: state

    defp unlisten(%{ref: ref, watched: watched} = state) when ref != nil and map_size(watched) == 0 do
      Postgrex.Notifications.unlisten(state.conn, ref)
      %{state | ref: nil}
    end

    defp unlisten(state), do: state
  end
end
