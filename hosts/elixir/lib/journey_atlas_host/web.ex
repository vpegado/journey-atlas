defmodule JourneyAtlasHost.Web do
  @moduledoc """
  What this host serves: the engine's API and, when it issues session tokens, `POST /sessions`, which
  starts an anonymous session, and `DELETE /sessions/current`, which signs out.
  """
  @behaviour Plug
  import Plug.Conn
  alias JourneyAtlasHost.Tokens

  @impl true
  def init(opts), do: {Keyword.fetch!(opts, :tokens), JourneyAtlas.Plug.init(pass_through: false)}

  @impl true
  def call(%{method: "POST", path_info: ["sessions"]} = conn, {true, _}) do
    session = Base.encode16(:crypto.strong_rand_bytes(16), case: :lower)

    conn
    |> put_resp_header("content-type", "application/json")
    |> put_resp_header("cache-control", "no-store")
    |> send_resp(201, JSON.encode!(%{"token" => Tokens.issue(session, nil)}))
  end

  def call(%{method: "DELETE", path_info: ["sessions", "current"]} = conn, {true, _}) do
    with %{session: session} <- Tokens.identify(conn), do: JourneyAtlas.Engine.sign_out(session)
    send_resp(conn, 204, "")
  end

  def call(conn, {_, engine}), do: JourneyAtlas.Plug.call(conn, engine)
end
