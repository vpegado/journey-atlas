defmodule JourneyAtlasHost.Tokens do
  @moduledoc """
  Session tokens this host issues itself, with no gateway in front: see "Tokens" in
  engines/README.md. A token is 256 random bits; only its hash is stored, so the database holds
  nothing that opens a session.
  """
  use Supervisor

  @schema [
    """
    CREATE TABLE IF NOT EXISTS session_tokens (
      hash text PRIMARY KEY, session_id text NOT NULL, signed_in_at bigint, expires_at bigint NOT NULL)
    """,
    "CREATE INDEX IF NOT EXISTS session_tokens_expires_at ON session_tokens (expires_at)"
  ]

  # A token is good for the sign-in it was issued for: signing the session in, which the engine
  # saves in its own table, ends every token from before at that same moment. One planted on someone
  # before they signed in is then worth nothing, with no moment in between.
  @find """
  SELECT t.session_id FROM session_tokens t LEFT JOIN sessions s ON s.id = t.session_id
  WHERE t.hash = $1 AND t.expires_at > $2 AND t.signed_in_at IS NOT DISTINCT FROM s.signed_in_at AND s.ended_at IS NULL
  """

  # Issuing one also deletes some that have expired, so they do not pile up.
  @issue """
  WITH expired AS (DELETE FROM session_tokens WHERE hash IN (SELECT hash FROM session_tokens WHERE expires_at <= $5 LIMIT 100))
  INSERT INTO session_tokens (hash, session_id, signed_in_at, expires_at) VALUES ($1, $2, $3, $4)
  """

  def start_link(config), do: Supervisor.start_link(__MODULE__, config, name: __MODULE__)

  @impl true
  def init(config) do
    :persistent_term.put({__MODULE__, :ttl_ms}, config.session_ttl_ms)

    # Without sequential scans, as in the engine: a plan made while the table is small is kept.
    options =
      [name: __MODULE__.Pool, pool_size: 5, after_connect: {Postgrex, :query!, ["SET enable_seqscan = off", []]}] ++
        JourneyAtlas.Store.connect_opts(config.database_url)

    children = [
      {Postgrex, options},
      %{id: :migrate, start: {__MODULE__, :migrate, []}, restart: :transient}
    ]

    Supervisor.init(children, strategy: :one_for_one)
  end

  @doc false
  def migrate do
    for sql <- @schema, do: Postgrex.query!(__MODULE__.Pool, sql, [])
    :ignore
  end

  @doc "A new token for a session, as it is now signed in: nil when it is not."
  def issue(session, signed_in_at) do
    token = Base.url_encode64(:crypto.strong_rand_bytes(32), padding: false)
    now = System.system_time(:millisecond)
    expires = now + :persistent_term.get({__MODULE__, :ttl_ms})
    Postgrex.query!(__MODULE__.Pool, @issue, [hash(token), session, signed_in_at, expires, now], cache_statement: "issue")
    token
  end

  @doc "The engine's `:identify`: the session of a request's `Authorization: Bearer` token, or nil without a valid one."
  def identify(conn) do
    with [header | _] <- Plug.Conn.get_req_header(conn, "authorization"),
         [_, token] <- Regex.run(~r/^Bearer +([\w-]+)$/i, header),
         %{rows: [[session]]} <-
           Postgrex.query!(__MODULE__.Pool, @find, [hash(token), System.system_time(:millisecond)], cache_statement: "find") do
      # The engine knows the session's user, from when it signed in.
      %{session: session, user: nil}
    else
      _ -> nil
    end
  end

  defp hash(token), do: :crypto.hash(:sha256, token) |> Base.encode16(case: :lower)
end
