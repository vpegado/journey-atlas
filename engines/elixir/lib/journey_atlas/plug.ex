defmodule JourneyAtlas.Plug do
  @moduledoc """
  The journey API, to mount in the host's router: `forward "/journeys-api", JourneyAtlas.Plug` in
  Phoenix, `forward "/journeys-api", to: JourneyAtlas.Plug` in a Plug.Router, or
  `plug JourneyAtlas.Plug` in a pipeline. It serves the API under the
  engine's `:base_path`, which it strips when the host has not, and answers and halts. Any other
  path passes through untouched, so the rest of the pipeline can handle it; with
  `pass_through: false`, the plug answers it 404 itself, for a host that serves only the engine.
  """
  @behaviour Plug
  alias JourneyAtlas.{Engine, Router}

  @impl true
  def init(opts), do: Keyword.get(opts, :pass_through, true)

  @impl true
  def call(conn, pass_through) do
    base = String.split(Engine.runtime().base_path, "/", trim: true)

    conn =
      if base != [] and List.starts_with?(conn.path_info, base),
        do: %{
          conn
          | path_info: Enum.drop(conn.path_info, length(base)),
            script_name: conn.script_name ++ base
        },
        else: conn

    case conn.path_info do
      ["health"] ->
        conn |> Router.call(Router.init([])) |> Plug.Conn.halt()

      ["journeys" | _] ->
        conn |> Router.call(Router.init([])) |> Plug.Conn.halt()

      # The journey editor's endpoints, only with the inspector on.
      path
      when path in [["copy", "source"], ["authoring"]] or (is_list(path) and hd(path) == "drafts") ->
        if Engine.runtime().inspector or not pass_through,
          do: conn |> Router.call(Router.init([])) |> Plug.Conn.halt(),
          else: conn

      _ when pass_through ->
        conn

      _ ->
        conn |> Router.call(Router.init([])) |> Plug.Conn.halt()
    end
  end
end
