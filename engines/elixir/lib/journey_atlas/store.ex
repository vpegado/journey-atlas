defmodule JourneyAtlas.Store do
  @moduledoc """
  SQLite persistence, with the same tables as the other engines. The writer process owns the one
  connection that writes. Reads go to one of several reader processes, one per scheduler, each
  with its own read-only connection, so they run alongside the writer and each other. SQLite's
  write-ahead log shows a reader every committed write, and a write commits before it replies.
  """
  use GenServer
  alias Exqlite.Sqlite3

  @schema """
  CREATE TABLE IF NOT EXISTS definitions (
    journey TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL,
    PRIMARY KEY (journey, version));
  CREATE TABLE IF NOT EXISTS instances (
    id TEXT PRIMARY KEY, journey TEXT NOT NULL, version INTEGER NOT NULL,
    state TEXT NOT NULL, context TEXT NOT NULL, etag INTEGER NOT NULL,
    final INTEGER NOT NULL DEFAULT 0, outcome TEXT,
    timer_event TEXT, timer_due INTEGER,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS instances_timer_due ON instances (timer_due) WHERE timer_due IS NOT NULL;
  CREATE TABLE IF NOT EXISTS history (
    instance TEXT NOT NULL, seq INTEGER NOT NULL, event TEXT NOT NULL,
    from_state TEXT, to_state TEXT NOT NULL, channel TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (instance, seq));
  """

  @doc "The writer, then the readers, in the order they must start: the writer creates the tables."
  def child_specs(path) do
    readers = for i <- 1..System.schedulers_online(), do: Module.concat(__MODULE__, "Reader#{i}")
    :persistent_term.put({__MODULE__, :readers}, List.to_tuple(readers))
    writer = %{id: __MODULE__, start: {GenServer, :start_link, [__MODULE__, {path, :writer}, [name: __MODULE__]]}}
    [writer | for(name <- readers, do: %{id: name, start: {GenServer, :start_link, [__MODULE__, {path, :reader}, [name: name]]}})]
  end

  # Writes
  @doc "Stores a journey version; returns true when it replaced a different body under the same version."
  def save_definition(journey, version, body), do: GenServer.call(__MODULE__, {:save_definition, journey, version, body})
  def insert(instance, entry), do: GenServer.call(__MODULE__, {:insert, instance, entry})
  @doc "Saves a transition if the instance is still at expected_etag; returns false on a conflict."
  def update(instance, expected_etag, entry), do: GenServer.call(__MODULE__, {:update, instance, expected_etag, entry})

  # Reads
  def definition(journey, version), do: GenServer.call(reader(), {:definition, journey, version})
  def get(id), do: GenServer.call(reader(), {:get, id})
  def history(id), do: GenServer.call(reader(), {:history, id})
  def due_timers(now), do: GenServer.call(reader(), {:due_timers, now})
  def health_rows, do: GenServer.call(reader(), :health_rows)

  # The reader for the caller's scheduler, so concurrent callers spread over the readers.
  defp reader do
    readers = :persistent_term.get({__MODULE__, :readers})
    elem(readers, rem(:erlang.system_info(:scheduler_id) - 1, tuple_size(readers)))
  end

  @impl true
  def init({path, :writer}) do
    File.mkdir_p!(Path.dirname(path))
    {:ok, db} = Sqlite3.open(path)
    :ok = Sqlite3.execute(db, "PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;")
    :ok = Sqlite3.execute(db, @schema)
    {:ok, db}
  end

  def init({path, :reader}) do
    {:ok, db} = Sqlite3.open(path)
    :ok = Sqlite3.execute(db, "PRAGMA busy_timeout = 5000; PRAGMA query_only = ON;")
    {:ok, db}
  end

  @impl true
  def handle_call({:save_definition, journey, version, body}, _from, db) do
    case query(db, "SELECT body FROM definitions WHERE journey = ?1 AND version = ?2", [journey, version]) do
      [[^body]] ->
        {:reply, false, db}

      existing ->
        run(db, "INSERT OR REPLACE INTO definitions (journey, version, body) VALUES (?1, ?2, ?3)", [journey, version, body])
        {:reply, existing != [], db}
    end
  end

  def handle_call({:definition, journey, version}, _from, db) do
    case query(db, "SELECT body FROM definitions WHERE journey = ?1 AND version = ?2", [journey, version]) do
      [[body]] -> {:reply, JSON.decode!(body), db}
      [] -> {:reply, nil, db}
    end
  end

  def handle_call({:insert, i, entry}, _from, db) do
    transaction(db, fn ->
      run(
        db,
        """
        INSERT INTO instances (id, journey, version, state, context, etag, final, outcome, timer_event, timer_due, created_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
        """,
        [i.id, i.journey, i.version, i.state, JSON.encode!(i.context), i.etag, bool(i.final), i.outcome,
         i.timer_event, i.timer_due, i.created_at, i.updated_at]
      )

      add_history(db, i.id, i.etag, entry)
    end)

    {:reply, :ok, db}
  end

  def handle_call({:get, id}, _from, db) do
    rows =
      query(
        db,
        """
        SELECT id, journey, version, state, context, etag, final, outcome, timer_event, timer_due, created_at, updated_at
        FROM instances WHERE id = ?1
        """,
        [id]
      )

    case rows do
      [[id, journey, version, state, context, etag, final, outcome, timer_event, timer_due, created_at, updated_at]] ->
        {:reply,
         %{id: id, journey: journey, version: version, state: state, context: JSON.decode!(context), etag: etag,
           final: final == 1, outcome: outcome, timer_event: timer_event, timer_due: timer_due,
           created_at: created_at, updated_at: updated_at}, db}

      [] ->
        {:reply, nil, db}
    end
  end

  def handle_call({:update, i, expected, entry}, _from, db) do
    result =
      transaction(db, fn ->
        run(
          db,
          """
          UPDATE instances SET state = ?1, context = ?2, etag = ?3, final = ?4, outcome = ?5,
            timer_event = ?6, timer_due = ?7, updated_at = ?8
          WHERE id = ?9 AND etag = ?10
          """,
          [i.state, JSON.encode!(i.context), i.etag, bool(i.final), i.outcome, i.timer_event, i.timer_due,
           i.updated_at, i.id, expected]
        )

        if Sqlite3.changes(db) == {:ok, 1} do
          add_history(db, i.id, i.etag, entry)
          true
        else
          :rollback
        end
      end)

    {:reply, result == true, db}
  end

  def handle_call({:history, id}, _from, db) do
    rows = query(db, "SELECT seq, event, from_state, to_state, channel, at FROM history WHERE instance = ?1 ORDER BY seq", [id])

    entries =
      for [seq, event, from, to, channel, at] <- rows,
          do: %{"seq" => seq, "event" => event, "from" => from, "to" => to, "channel" => channel, "at" => at}

    {:reply, entries, db}
  end

  def handle_call(:health_rows, _from, db) do
    rows =
      query(
        db,
        "SELECT i.journey, i.final, i.outcome, i.created_at, i.updated_at, h.channel " <>
          "FROM instances i LEFT JOIN history h ON h.instance = i.id AND h.seq = 1",
        []
      )

    {:reply,
     for [journey, final, outcome, created_at, updated_at, channel] <- rows do
       %{
         journey: journey,
         final: final == 1,
         outcome: outcome,
         created_at: created_at,
         updated_at: updated_at,
         channel: channel || "unknown"
       }
     end, db}
  end

  def handle_call({:due_timers, now}, _from, db) do
    rows = query(db, "SELECT id FROM instances WHERE timer_due IS NOT NULL AND timer_due <= ?1 ORDER BY timer_due", [now])
    {:reply, Enum.map(rows, &hd/1), db}
  end

  # An entry's seq is the etag its transition produced: every instance starts at etag 1 with one
  # entry, and every saved transition adds one entry and one to the etag.
  defp add_history(db, id, seq, e) do
    run(
      db,
      "INSERT INTO history (instance, seq, event, from_state, to_state, channel, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
      [id, seq, e.event, e.from, e.to, e.channel, e.at]
    )
  end

  defp transaction(db, fun) do
    :ok = Sqlite3.execute(db, "BEGIN")

    try do
      case fun.() do
        :rollback ->
          :ok = Sqlite3.execute(db, "ROLLBACK")
          :rollback

        result ->
          :ok = Sqlite3.execute(db, "COMMIT")
          result
      end
    rescue
      e ->
        Sqlite3.execute(db, "ROLLBACK")
        reraise e, __STACKTRACE__
    end
  end

  defp query(db, sql, args) do
    stmt = prepared(db, sql, args)
    {:ok, rows} = Sqlite3.fetch_all(db, stmt)
    rows
  end

  defp run(db, sql, args) do
    stmt = prepared(db, sql, args)
    :done = Sqlite3.step(db, stmt)
  end

  # Statements are compiled once and kept, by SQL text, in this process's dictionary: only the
  # store's process uses the connection. A kept statement is reset before it is bound again.
  defp prepared(db, sql, args) do
    stmt =
      case Process.get({:stmt, sql}) do
        nil ->
          {:ok, stmt} = Sqlite3.prepare(db, sql)
          Process.put({:stmt, sql}, stmt)
          stmt

        stmt ->
          :ok = Sqlite3.reset(stmt)
          stmt
      end

    :ok = Sqlite3.bind(stmt, args)
    stmt
  end

  defp bool(true), do: 1
  defp bool(_), do: 0
end
