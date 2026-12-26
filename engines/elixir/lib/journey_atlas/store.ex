defmodule JourneyAtlas.Store do
  @moduledoc """
  Postgres persistence, with the same tables as the other engines, through a pool of connections,
  one per scheduler.
  """

  @schema [
    """
    CREATE TABLE IF NOT EXISTS definitions (
      journey text NOT NULL, version integer NOT NULL, body text NOT NULL,
      PRIMARY KEY (journey, version))
    """,
    """
    CREATE TABLE IF NOT EXISTS instances (
      id text PRIMARY KEY, journey text NOT NULL, version integer NOT NULL,
      state text NOT NULL, context text NOT NULL, etag integer NOT NULL,
      final boolean NOT NULL DEFAULT false, outcome text,
      timer_event text, timer_due bigint,
      created_at text NOT NULL, updated_at text NOT NULL)
    """,
    "ALTER TABLE instances ADD COLUMN IF NOT EXISTS timer_left bigint",
    "ALTER TABLE instances ADD COLUMN IF NOT EXISTS fallback_since bigint",
    "ALTER TABLE instances ADD COLUMN IF NOT EXISTS fallback_ms bigint NOT NULL DEFAULT 0",
    "ALTER TABLE instances ADD COLUMN IF NOT EXISTS fallbacks integer NOT NULL DEFAULT 0",
    "ALTER TABLE instances ADD COLUMN IF NOT EXISTS next_journey text",
    "ALTER TABLE instances ADD COLUMN IF NOT EXISTS next_id text",
    "ALTER TABLE instances ADD COLUMN IF NOT EXISTS call_journey text",
    "ALTER TABLE instances ADD COLUMN IF NOT EXISTS call_id text",
    "ALTER TABLE instances ADD COLUMN IF NOT EXISTS caller_journey text",
    "ALTER TABLE instances ADD COLUMN IF NOT EXISTS caller_id text",
    "ALTER TABLE instances ADD COLUMN IF NOT EXISTS session_id text",
    "CREATE INDEX IF NOT EXISTS instances_call_id ON instances (call_id) WHERE call_id IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS instances_timer_due ON instances (timer_due) WHERE timer_due IS NOT NULL",
    """
    CREATE TABLE IF NOT EXISTS history (
      instance text NOT NULL, seq integer NOT NULL, event text NOT NULL,
      from_state text, to_state text NOT NULL, channel text NOT NULL, at text NOT NULL,
      PRIMARY KEY (instance, seq))
    """,
    "ALTER TABLE history ADD COLUMN IF NOT EXISTS client text",
    "ALTER TABLE history ADD COLUMN IF NOT EXISTS actor text",
    """
    CREATE TABLE IF NOT EXISTS sessions (
      id text PRIMARY KEY, user_id text, created_at text NOT NULL, ended_at text)
    """,
    "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS signed_in_at bigint",
    "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS sign_in_level text",
    "ALTER TABLE instances ADD COLUMN IF NOT EXISTS redacted_at text",
    """
    CREATE TABLE IF NOT EXISTS past_instances (
      journey text NOT NULL, final boolean NOT NULL, outcome text, created_at text NOT NULL, updated_at text NOT NULL,
      channel text, fallbacks integer NOT NULL, fallback_ms bigint NOT NULL)
    """,
    "ALTER TABLE past_instances ADD COLUMN IF NOT EXISTS version integer",
    "ALTER TABLE instances ADD COLUMN IF NOT EXISTS erase_requested_at text",
    "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS erase_requested_at text",
    "ALTER TABLE instances ADD COLUMN IF NOT EXISTS release_key text",
    """
    CREATE TABLE IF NOT EXISTS releases (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, journey text NOT NULL, version integer NOT NULL, share integer NOT NULL,
      changed_by text NOT NULL, reason text NOT NULL, at text NOT NULL)
    """,
    "CREATE INDEX IF NOT EXISTS releases_journey ON releases (journey, version, id)",
    "CREATE INDEX IF NOT EXISTS instances_next_id ON instances (next_id) WHERE next_id IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS instances_caller_id ON instances (caller_id) WHERE caller_id IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS instances_session_id ON instances (session_id) WHERE session_id IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS instances_erase_requested_at ON instances (erase_requested_at) WHERE erase_requested_at IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions (user_id) WHERE user_id IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS sessions_erase_requested_at ON sessions (erase_requested_at) WHERE erase_requested_at IS NOT NULL"
  ]

  @doc """
  The connection pool, for the given postgres:// URL. As in libpq, a `host` query parameter that
  starts with `/` names the folder of a Unix socket file, which then replaces the URL's host.
  """
  def child_spec(url) do
    # Lookups by id always use the index. Postgres keeps a statement's plan, and one made while a
    # table is small reads all of it, on every request, until the table is next analyzed.
    after_connect = {Postgrex, :query!, ["SET enable_seqscan = off", []]}
    opts = [name: __MODULE__, pool_size: System.schedulers_online(), after_connect: after_connect] ++ connect_opts(url)
    %{id: __MODULE__, start: {Postgrex, :start_link, [opts]}}
  end

  @doc "Postgrex's options to connect to the database at a postgres:// URL."
  def connect_opts(url) do
    uri = URI.parse(url)
    [user | password] = String.split(uri.userinfo || "", ":", parts: 2)

    host =
      case URI.decode_query(uri.query || "") do
        %{"host" => "/" <> _ = dir} -> [socket_dir: dir]
        %{"host" => host} -> [hostname: host]
        _ -> [hostname: uri.host || "localhost"]
      end

    host ++
      [port: uri.port || 5432, database: String.trim_leading(uri.path || "", "/")] ++
      if(user != "", do: [username: URI.decode(user)], else: []) ++
      Enum.map(password, &{:password, URI.decode(&1)})
  end

  @doc "Creates the tables."
  def migrate, do: Enum.each(@schema, &Postgrex.query!(__MODULE__, &1, []))

  @doc "Stores a journey version; returns true when it replaced a different body under the same version."
  def save_definition(journey, version, body) do
    case query("SELECT body FROM definitions WHERE journey = $1 AND version = $2", [journey, version]) do
      [[^body]] ->
        false

      existing ->
        query(
          "INSERT INTO definitions (journey, version, body) VALUES ($1, $2, $3) " <>
            "ON CONFLICT (journey, version) DO UPDATE SET body = excluded.body",
          [journey, version, body]
        )

        existing != []
    end
  end

  def definition(journey, version) do
    case query("SELECT body FROM definitions WHERE journey = $1 AND version = $2", [journey, version]) do
      [[body]] -> JSON.decode!(body)
      [] -> nil
    end
  end

  # The instance and its history entry are saved by one statement, so together and in one round
  # trip. An entry's seq is the etag its transition produced: every instance starts at etag 1 with
  # one entry, and every saved transition adds one entry and one to the etag. created_at and
  # updated_at are the time of the instance's first and latest entry; only the health dashboard
  # reads them. A transition ends a fallback: the time since fallback_since is added to fallback_ms.
  #
  # key is what the host gave to choose its version by; without one, it takes on that of the instance
  # `from`, which led to it.
  def insert(i, e, key \\ nil, from \\ nil) do
    query(
      """
      WITH i AS (
        INSERT INTO instances (id, journey, version, state, context, etag, final, outcome, timer_event, timer_due, created_at, updated_at, caller_journey, caller_id, session_id, release_key)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $15, $15, $17, $18, $19, COALESCE($21, (SELECT f.release_key FROM instances f WHERE f.id = $22))))
      INSERT INTO history (instance, seq, event, from_state, to_state, channel, client, at, actor) VALUES ($1, $6, $11, $12, $13, $14, $16, $15, $20)
      """,
      [i.id, i.journey, i.version, i.state, JSON.encode!(i.context), i.etag, i.final, i.outcome, i.timer_event,
       i.timer_due, e.event, e.from, e.to, e.channel, e.at, e.client, get_in(i, [:caller, :journey]), get_in(i, [:caller, :id]),
       Map.get(i, :session), e.actor, key, from]
    )

    :ok
  end

  @doc """
  What decides the version a new instance of a journey starts on, when it has a candidate, `version`:
  `{share, key, user}`, the share it has, as stored, the key the instance `from` that led to it was
  started with, and the user of the session.
  """
  def choice(journey, version, from, session) do
    [[share, key, user]] =
      query(
        """
        SELECT (SELECT share FROM releases WHERE journey = $1 AND version = $2 ORDER BY id DESC LIMIT 1),
          (SELECT release_key FROM instances WHERE id = $3), (SELECT user_id FROM sessions WHERE id = $4)
        """,
        [journey, version, from, session]
      )

    {share || 0, key, user}
  end

  def add_share(journey, version, share, by, reason, at) do
    execute("INSERT INTO releases (journey, version, share, changed_by, reason, at) VALUES ($1, $2, $3, $4, $5, $6)", [
      journey, version, share, by, reason, at
    ])

    :ok
  end

  @doc "Every change to a candidate's share, as stored, the latest first."
  def shares(journey, version) do
    rows = query("SELECT share, changed_by, reason, at FROM releases WHERE journey = $1 AND version = $2 ORDER BY id DESC", [journey, version])
    for [share, by, reason, at] <- rows, do: %{share: share, by: by, reason: reason, at: at}
  end

  # Only the columns an instance needs, which makes each read cheaper to decode.
  def get(id) do
    rows =
      query(
        "SELECT journey, version, state, context, etag, final, outcome, timer_event, timer_due, timer_left, fallback_since, next_journey, next_id, call_journey, call_id, caller_journey, caller_id, session_id FROM instances WHERE id = $1 AND redacted_at IS NULL",
        [id]
      )

    case rows do
      [[journey, version, state, context, etag, final, outcome, timer_event, timer_due, timer_left, fallback_since, next_journey, next_id,
        call_journey, call_id, caller_journey, caller_id, session]] ->
        %{id: id, journey: journey, version: version, state: state, context: JSON.decode!(context), etag: etag,
          final: final, outcome: outcome, timer_event: timer_event, timer_due: timer_due, timer_left: timer_left,
          fallback_since: fallback_since, next: ref(next_journey, next_id), call: ref(call_journey, call_id), caller: ref(caller_journey, caller_id),
          session: session}

      [] ->
        nil
    end
  end

  defp ref(nil, _id), do: nil
  defp ref(journey, id), do: %{journey: journey, id: id}

  @doc """
  The stored session with this id, and the instance with this id and whose it is, in one round trip:
  `{session, instance}`, each nil when there is none.
  """
  def access(session, instance) do
    [[caller, caller_user, ended_at, signed_in_at, level, journey, session_id, owner]] =
      query(
        """
        SELECT c.id, c.user_id, c.ended_at, c.signed_in_at, c.sign_in_level, i.journey, i.session_id, o.user_id
        FROM (SELECT 1) AS one LEFT JOIN sessions c ON c.id = $1 LEFT JOIN instances i ON i.id = $2 AND i.redacted_at IS NULL LEFT JOIN sessions o ON o.id = i.session_id
        """,
        [session, instance]
      )

    {caller && %{user: caller_user, ended: ended_at != nil, signed_in_at: signed_in_at, level: level}, journey && %{journey: journey, session: session_id, user: owner}}
  end

  @doc """
  Stores a session, or gives a stored one without a user this one, and returns it as it then is. A
  session keeps its first user, and takes none once it has ended.
  """
  def save_session(id, user, at) do
    [[user, ended_at, signed_in_at, level]] =
      query(
        """
        INSERT INTO sessions (id, user_id, created_at) VALUES ($1, $2, $3)
        ON CONFLICT (id) DO UPDATE SET user_id = CASE WHEN sessions.ended_at IS NULL THEN COALESCE(sessions.user_id, excluded.user_id) ELSE sessions.user_id END
        RETURNING user_id, ended_at, signed_in_at, sign_in_level
        """,
        [id, user, at]
      )

    %{user: user, ended: ended_at != nil, signed_in_at: signed_in_at, level: level}
  end

  @doc """
  Saves a transition if the instance is still at expected_etag; returns false on a conflict. With a
  `change` to the session that acts, both are saved in one transaction, or neither: then
  `:session_taken` when the session has ended or has another user by now.
  """
  def update(i, expected, e, change \\ nil)
  def update(i, expected, e, nil), do: save(__MODULE__, i, expected, e)

  def update(i, expected, e, change) do
    result =
      Postgrex.transaction(__MODULE__, fn conn ->
        cond do
          not save(conn, i, expected, e) -> Postgrex.rollback(conn, false)
          not apply_change(conn, change) -> Postgrex.rollback(conn, :session_taken)
          true -> true
        end
      end)

    case result do
      {:ok, true} -> true
      {:error, reason} when reason in [false, :session_taken] -> reason
    end
  end

  @doc """
  Signs a session in, ends it, or both, outside any transition. A change is `%{id, user, sign_in:
  %{at, level} | nil, ends, at}`. Returns false, with nothing saved, when a sign-in finds that the
  session has ended or has another user.
  """
  def change_session(change), do: apply_change(__MODULE__, change)

  defp apply_change(conn, change) do
    signed_in =
      change.sign_in == nil or
        execute(
          conn,
          """
          INSERT INTO sessions (id, user_id, created_at, signed_in_at, sign_in_level) VALUES ($1, $2, $3, $4, $5)
          ON CONFLICT (id) DO UPDATE SET user_id = excluded.user_id, signed_in_at = excluded.signed_in_at, sign_in_level = excluded.sign_in_level
          WHERE sessions.ended_at IS NULL AND (sessions.user_id IS NULL OR sessions.user_id = excluded.user_id)
          """,
          [change.id, change.user, change.at, change.sign_in.at, change.sign_in.level]
        ).num_rows == 1

    if signed_in and change.ends,
      do:
        execute(
          conn,
          """
          INSERT INTO sessions (id, user_id, created_at, ended_at) VALUES ($1, $2, $3, $3)
          ON CONFLICT (id) DO UPDATE SET ended_at = COALESCE(sessions.ended_at, excluded.ended_at)
          """,
          [change.id, change.user, change.at]
        )

    signed_in
  end

  defp save(conn, i, expected, e) do
    %{num_rows: n} =
      execute(
        conn,
        """
        WITH u AS (
          UPDATE instances SET state = $3, context = $4, etag = $5, final = $6, outcome = $7,
            timer_event = $8, timer_due = $9, timer_left = NULL,
            fallback_ms = fallback_ms + COALESCE($16::bigint - fallback_since, 0), fallback_since = NULL, updated_at = $14,
            next_journey = $17, next_id = $18, call_journey = $19, call_id = $20
          WHERE id = $1 AND etag = $2 RETURNING id)
        INSERT INTO history (instance, seq, event, from_state, to_state, channel, client, at, actor)
        SELECT id, $5, $10, $11, $12, $13, $15, $14, $21 FROM u
        """,
        [i.id, expected, i.state, JSON.encode!(i.context), i.etag, i.final, i.outcome, i.timer_event, i.timer_due,
         e.event, e.from, e.to, e.channel, e.at, e.client, e.at_ms, get_in(i, [:next, :journey]), get_in(i, [:next, :id]),
         get_in(i, [:call, :journey]), get_in(i, [:call, :id]), e.actor]
      )

    n == 1
  end

  @doc """
  Marks the step a fallback from `now`, and counts it, pausing the timer when `pause` is
  `{due, left}`. Only while the instance is still at `etag` and not already a fallback; returns
  whether this call marked it.
  """
  def start_fallback(id, etag, now, pause) do
    {due, left} = pause || {nil, nil}

    %{num_rows: n} =
      execute(
        """
        UPDATE instances SET fallback_since = $3, fallbacks = fallbacks + 1,
          timer_due = COALESCE($4::bigint, timer_due), timer_left = COALESCE($5::bigint, timer_left)
        WHERE id = $1 AND etag = $2 AND fallback_since IS NULL
        """,
        [id, etag, now, due, left]
      )

    n == 1
  end

  @doc """
  Ends a fallback at `now`: its time is added to fallback_ms, and the timer resumes with `due` when
  it was paused. Only while the instance is still at `etag` and in the fallback that was read.
  """
  def end_fallback(id, etag, since, now, due) do
    %{num_rows: n} =
      execute(
        """
        UPDATE instances SET fallback_ms = fallback_ms + COALESCE($4::bigint - fallback_since, 0), fallback_since = NULL,
          timer_due = COALESCE($5::bigint, timer_due), timer_left = NULL
        WHERE id = $1 AND etag = $2 AND fallback_since IS NOT DISTINCT FROM $3::bigint
        """,
        [id, etag, since, now, due]
      )

    n == 1
  end

  @doc "Tells change streams in every engine process on this database that a session has ended."
  def announce_ended(session) do
    execute("SELECT pg_notify($1, $2)", [JourneyAtlas.Changes.ended_channel(), session])
    :ok
  rescue
    e ->
      require Logger
      Logger.error("could not announce that a session ended: #{Exception.message(e)}")
      :error
  end

  @doc "Sends notifications on the change channel, in order, in one statement; see JourneyAtlas.Changes.Announcer."
  def announce(payloads) do
    execute("SELECT pg_notify($1, p) FROM unnest($2::text[]) WITH ORDINALITY AS a(p, n) ORDER BY n", [
      JourneyAtlas.Changes.channel(),
      payloads
    ])

    :ok
  rescue
    e ->
      require Logger
      Logger.error("could not announce #{length(payloads)} changes: #{Exception.message(e)}")
      :error
  end

  def history(id) do
    rows = query("SELECT seq, event, from_state, to_state, channel, client, actor, at FROM history WHERE instance = $1 ORDER BY seq", [id])

    for [seq, event, from, to, channel, client, actor, at] <- rows,
        do: %{"seq" => seq, "event" => event, "from" => from, "to" => to, "channel" => channel, "client" => client, "actor" => actor, "at" => at}
  end

  # The instances of journey $1 whose last event was before $2, and that ended in any other outcome
  # than "abandoned" ($3 false); or that ended in it, or still run with neither a timer to come after
  # $4 nor a called journey to wait for ($3 true). One a caller has yet to take the outcome of is left.
  # With a version $6, only the instances on it ($7 true), or only the others.
  @expired """
  i.journey = $1 AND i.redacted_at IS NULL AND i.updated_at COLLATE "C" < $2
  AND CASE WHEN i.final THEN (i.outcome IS NOT DISTINCT FROM 'abandoned') = $3::boolean AND NOT EXISTS (SELECT 1 FROM instances c WHERE c.call_id = i.id)
    ELSE $3::boolean AND i.call_id IS NULL AND COALESCE(i.timer_due, 0) <= $4::bigint END
  AND ($6::integer IS NULL OR (i.version = $6) = $7::boolean)
  """

  @doc """
  Removes up to `limit` instances of a journey whose last event was before `before`, with their
  history, in one statement, and returns them as `{id, etag}`. With `{version, only}`, only those on
  that version, or only the others. What health counts is kept, without
  anything that says whose they were. One that is being changed is left for the next time.
  """
  def remove(journey, abandoned, before, now, limit, {version, only} \\ {nil, nil}) do
    rows =
      query(
        """
        WITH gone AS (
          DELETE FROM instances WHERE id = ANY(ARRAY(SELECT i.id FROM instances i WHERE #{@expired} LIMIT $5 FOR UPDATE SKIP LOCKED))
          RETURNING id, etag, journey, version, final, outcome, created_at, updated_at, fallbacks, fallback_ms),
        kept AS (
          INSERT INTO past_instances (journey, version, final, outcome, created_at, updated_at, channel, fallbacks, fallback_ms)
          SELECT g.journey, g.version, g.final, g.outcome, g.created_at, g.updated_at, h.channel, g.fallbacks, g.fallback_ms
          FROM gone g LEFT JOIN history h ON h.instance = g.id AND h.seq = 1),
        entries AS (DELETE FROM history h USING gone g WHERE h.instance = g.id)
        SELECT id, etag FROM gone
        """,
        [journey, before, abandoned, now, limit, version, only]
      )

    Enum.map(rows, &List.to_tuple/1)
  end

  @doc "Up to `limit` instances that `remove/6` would take, with what it takes to redact them instead."
  def expired(journey, abandoned, before, now, limit, {version, only} \\ {nil, nil}) do
    rows =
      query("SELECT i.id, i.version, i.etag, i.context FROM instances i WHERE #{@expired} LIMIT $5", [journey, before, abandoned, now, limit, version, only])

    for [id, version, etag, context] <- rows,
        do: %{id: id, journey: journey, version: version, etag: etag, context: JSON.decode!(context)}
  end

  @doc """
  Leaves an instance only this context, if it is still at `etag`: false when it is not. It has no
  session and no timer then, and its history no longer says who acted. updated_at stays, as health
  measures by it.
  """
  def redact(id, etag, context, at) do
    %{num_rows: n} =
      execute(
        """
        WITH u AS (
          UPDATE instances SET context = $3, etag = etag + 1, redacted_at = $4, session_id = NULL, release_key = NULL, timer_event = NULL, timer_due = NULL, timer_left = NULL
          WHERE id = $1 AND etag = $2 AND redacted_at IS NULL RETURNING id, etag, state),
        actors AS (UPDATE history SET actor = NULL WHERE instance IN (SELECT id FROM u) AND actor <> 'system')
        INSERT INTO history (instance, seq, event, from_state, to_state, channel, client, at, actor)
        SELECT id, etag, 'redacted', state, state, 'system', NULL, $4, 'system' FROM u
        """,
        [id, etag, JSON.encode!(context), at]
      )

    n == 1
  end

  @doc "Tells every engine process on this database that keeps instances in memory that these are gone."
  def announce_removed([]), do: :ok

  def announce_removed(ids) do
    execute("SELECT pg_notify($1, p) FROM unnest($2::text[]) AS p", [JourneyAtlas.Changes.removed_channel(), ids])
    :ok
  rescue
    e ->
      require Logger
      Logger.error("could not announce that instances are gone: #{Exception.message(e)}")
      :error
  end

  @doc "Which of these instances are gone."
  def gone(ids) do
    rows = query("SELECT g.id FROM unnest($1::text[]) AS g(id) WHERE NOT EXISTS (SELECT 1 FROM instances i WHERE i.id = g.id AND i.redacted_at IS NULL)", [ids])
    Enum.map(rows, &hd/1)
  end

  @doc "Records that a session, or a user's sessions, are to be erased."
  def request_session_erasure(session, user, at),
    do: execute("UPDATE sessions SET erase_requested_at = $3 WHERE id = $1::text OR user_id = $2::text", [session, user, at])

  @doc """
  Records that an instance, or those of a session or of a user's sessions, are to be erased, with
  every instance linked to them by then or call, either way. Returns them all, also those asked for
  before.
  """
  def request_erasure(target, at) do
    rows =
      query(
        """
        WITH RECURSIVE found(id) AS (
          (SELECT id FROM instances WHERE id = $1::text
           UNION ALL SELECT id FROM instances WHERE session_id = $2::text
           UNION ALL SELECT i.id FROM sessions s JOIN instances i ON i.session_id = s.id WHERE s.user_id = $3::text)
          UNION
          SELECT l.id FROM found f CROSS JOIN LATERAL (
            SELECT unnest(ARRAY[a.next_id, a.call_id, a.caller_id]) AS id FROM instances a WHERE a.id = f.id
            UNION ALL SELECT b.id FROM instances b WHERE b.next_id = f.id
            UNION ALL SELECT b.id FROM instances b WHERE b.call_id = f.id
            UNION ALL SELECT b.id FROM instances b WHERE b.caller_id = f.id) l WHERE l.id IS NOT NULL)
        UPDATE instances SET erase_requested_at = COALESCE(erase_requested_at, $4) WHERE id IN (SELECT id FROM found)
        RETURNING id, journey, version, updated_at, final AND outcome IS DISTINCT FROM 'abandoned'
        """,
        [target[:instance], target[:session], target[:user], at]
      )

    Enum.map(rows, &to_erase/1)
  end

  defp to_erase([id, journey, version, updated_at, finished]),
    do: %{id: id, journey: journey, version: version, updated_at: updated_at, finished: finished}

  @doc "The journeys and versions of the instances still to be erased."
  def erasure_journeys do
    for [journey, version] <- query("SELECT DISTINCT journey, version FROM instances WHERE erase_requested_at IS NOT NULL", []),
        do: %{journey: journey, version: version}
  end

  @doc "Up to `limit` of those of one. Unless `before` is nil, the finished ones only if their last event was before it."
  def due_erasures(%{journey: journey, version: version}, before, limit) do
    rows =
      query(
        """
        SELECT id, journey, version, updated_at, final AND outcome IS DISTINCT FROM 'abandoned' FROM instances
        WHERE erase_requested_at IS NOT NULL AND journey = $1 AND version = $2 AND ($3::text IS NULL OR updated_at COLLATE "C" < $3 OR NOT (final AND outcome IS DISTINCT FROM 'abandoned')) LIMIT $4
        """,
        [journey, version, before, limit]
      )

    Enum.map(rows, &to_erase/1)
  end

  @doc """
  Deletes those of `ids` with their history. Unless `before` is nil, it takes the finished ones only
  if their last event was before it. It waits for a step being saved, and returns them as `{id, etag}`, and the ids of the
  instances they had started. One that still ran counts as started but not finished, with the outcome
  "erased", so it does not weigh on its journey's health.
  """
  def erase(ids, before, at) do
    rows =
      query(
        """
        WITH gone AS (
          DELETE FROM instances WHERE id = ANY($1::text[]) AND ($2::text IS NULL OR updated_at COLLATE "C" < $2 OR NOT (final AND outcome IS DISTINCT FROM 'abandoned'))
          RETURNING id, etag, journey, version, final, outcome, created_at, updated_at, fallbacks, fallback_ms, redacted_at, next_id, call_id),
        kept AS (
          INSERT INTO past_instances (journey, version, final, outcome, created_at, updated_at, channel, fallbacks, fallback_ms)
          SELECT g.journey, g.version, g.final, CASE WHEN g.final OR g.redacted_at IS NOT NULL THEN g.outcome ELSE 'erased' END, g.created_at,
            CASE WHEN g.final OR g.redacted_at IS NOT NULL THEN g.updated_at ELSE $3 END, h.channel, g.fallbacks, g.fallback_ms
          FROM gone g LEFT JOIN history h ON h.instance = g.id AND h.seq = 1),
        entries AS (DELETE FROM history h USING gone g WHERE h.instance = g.id)
        SELECT id, etag, next_id, call_id FROM gone
        """,
        [ids, before, at]
      )

    {for([id, etag, _, _] <- rows, do: {id, etag}), for([_, _ | linked] <- rows, id <- linked, id != nil, do: id)}
  end

  @doc """
  Ends the sessions to be erased that no instance belongs to any more, and forgets whose they were.
  Their ids stay, so that they stay ended, and are returned.
  """
  def forget_sessions(at) do
    rows =
      query(
        """
        UPDATE sessions s SET user_id = NULL, signed_in_at = NULL, sign_in_level = NULL, ended_at = COALESCE(s.ended_at, $1), erase_requested_at = NULL
        WHERE s.erase_requested_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM instances i WHERE i.session_id = s.id) RETURNING s.id
        """,
        [at]
      )

    Enum.map(rows, &hd/1)
  end

  @doc "The instances that wait for a journey they called whose instance is gone."
  def lost_calls do
    rows =
      query(
        "SELECT c.id FROM instances c WHERE c.call_id IS NOT NULL AND NOT c.final " <>
          "AND NOT EXISTS (SELECT 1 FROM instances called WHERE called.id = c.call_id AND called.redacted_at IS NULL)",
        []
      )

    Enum.map(rows, &hd/1)
  end

  @doc "Removes the sessions no instance belongs to that started, signed in and ended, if they did, before `at`, which is `ms`."
  def remove_sessions(at, ms) do
    execute(
      """
      DELETE FROM sessions s WHERE s.created_at COLLATE "C" < $1 AND COALESCE(s.ended_at, '') COLLATE "C" < $1 AND COALESCE(s.signed_in_at, 0) < $2::bigint
      AND NOT EXISTS (SELECT 1 FROM instances i WHERE i.session_id = s.id)
      """,
      [at, ms]
    )

    :ok
  end

  @doc "Every instance with the channel that started it, for the health dashboard, also those since removed."
  def health_rows do
    rows =
      query(
        "SELECT i.journey, i.version, i.final, i.outcome, i.created_at, i.updated_at, h.channel, i.fallbacks, i.fallback_ms " <>
          "FROM instances i LEFT JOIN history h ON h.instance = i.id AND h.seq = 1 " <>
          "UNION ALL SELECT journey, version, final, outcome, created_at, updated_at, channel, fallbacks, fallback_ms FROM past_instances",
        []
      )

    for [journey, version, final, outcome, created_at, updated_at, channel, fallbacks, fallback_ms] <- rows do
      %{journey: journey, version: version, final: final, outcome: outcome, created_at: created_at, updated_at: updated_at,
        channel: channel || "unknown", fallbacks: fallbacks, fallback_ms: fallback_ms}
    end
  end

  def due_timers(now) do
    rows = query("SELECT id FROM instances WHERE timer_due IS NOT NULL AND timer_due <= $1 ORDER BY timer_due", [now])
    Enum.map(rows, &hd/1)
  end

  @doc "The ended instances whose caller still waits for them."
  def ended_calls do
    rows =
      query(
        "SELECT called.id FROM instances caller JOIN instances called ON called.id = caller.call_id " <>
          "WHERE caller.call_id IS NOT NULL AND called.final",
        []
      )

    Enum.map(rows, &hd/1)
  end

  defp query(sql, args), do: execute(sql, args).rows

  # Each statement is prepared once per connection, under a name made from its text, and reused.
  defp execute(conn \\ __MODULE__, sql, args),
    do: Postgrex.query!(conn, sql, args, cache_statement: "s#{:erlang.phash2(sql)}")
end
