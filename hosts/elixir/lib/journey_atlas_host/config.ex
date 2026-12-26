defmodule JourneyAtlasHost.Config do
  @moduledoc "Reads the environment variables shared by every engine in this repository; see engines/README.md."

  @root Path.expand("../../../..", __DIR__)

  def root, do: @root

  def load do
    %{
      port: env_int("PORT", 4002),
      journey_dirs: env_list("JOURNEY_DIRS", "journeys"),
      # Candidate versions of those journeys; see "Gradual release" in engines/README.md.
      candidate_dirs: env_list("CANDIDATE_DIRS", ""),
      copy_files: env_list("COPY_FILES", "copy/catalog.json"),
      schema_dir: from_root(System.get_env("SCHEMA_DIR", "schemas/components")),
      # Through the socket file of engines/postgres.sh, which is cheaper than TCP.
      database_url:
        System.get_env("DATABASE_URL", "postgres://atlas@localhost/atlas_elixir?host=" <> URI.encode_www_form(from_root("engines/.postgres"))),
      analytics_log:
        case System.get_env("ANALYTICS_LOG", "hosts/elixir/data/analytics.ndjson") do
          "-" -> "-"
          path -> from_root(path)
        end,
      timer_poll_ms: env_int("TIMER_POLL_MS", 1000),
      invoke_timeout_ms: env_int("INVOKE_TIMEOUT_MS", 10_000),
      fallback_pause_max_ms: env_int("FALLBACK_PAUSE_MAX_MS", 30 * 24 * 3600 * 1000),
      retention_poll_ms: env_int("RETENTION_POLL_MS", 3600 * 1000),
      # 0 keeps sessions for good.
      session_keep_ms: env_int("SESSION_KEEP_MS", 0),
      default_locale: System.get_env("DEFAULT_LOCALE", "en"),
      coverage_files: env_list("COVERAGE_FILES", "conformance/coverage.ndjson"),
      inspector: System.get_env("INSPECTOR") == "true",
      # Who may reach an instance: anyone, a session with a token this host issues, or one a gateway vouches for.
      sessions: sessions(),
      # With tokens, how long a token lasts.
      session_ttl_ms: env_int("SESSION_TTL_MS", 24 * 3600 * 1000),
      # With a gateway, what it signs Journey-Session with.
      session_secret: System.get_env("SESSION_SECRET", ""),
      supported_apps: from_root(System.get_env("SUPPORTED_APPS", "design-system/supported.json"))
    }
  end

  defp sessions do
    sessions = if (value = System.get_env("SESSIONS", "")) == "", do: "tokens", else: value
    unless sessions in ~w(open tokens gateway), do: raise("SESSIONS must be tokens, gateway or open")

    if (sessions == "gateway") != (System.get_env("SESSION_SECRET", "") != ""),
      do: raise("SESSIONS=gateway and SESSION_SECRET go together")

    String.to_atom(sessions)
  end

  defp from_root(path), do: Path.expand(path, @root)
  defp env_int(name, default), do: name |> System.get_env(to_string(default)) |> String.to_integer()

  defp env_list(name, default),
    do: name |> System.get_env(default) |> String.split(":", trim: true) |> Enum.map(&from_root/1)
end
