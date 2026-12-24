defmodule JourneyAtlasHost.Config do
  @moduledoc "Reads the environment variables shared by every engine in this repository; see engines/README.md."

  @root Path.expand("../../../..", __DIR__)

  def root, do: @root

  def load do
    %{
      port: env_int("PORT", 4002),
      journey_dirs: env_list("JOURNEY_DIRS", "journeys"),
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
      default_locale: System.get_env("DEFAULT_LOCALE", "en"),
      coverage_files: env_list("COVERAGE_FILES", "conformance/coverage.ndjson"),
      inspector: System.get_env("INSPECTOR") == "true",
      # What a gateway signs Journey-Session with; sessions are off without it.
      session_secret: if((secret = System.get_env("SESSION_SECRET", "")) != "", do: secret),
      supported_apps: from_root(System.get_env("SUPPORTED_APPS", "design-system/supported.json"))
    }
  end

  defp from_root(path), do: Path.expand(path, @root)
  defp env_int(name, default), do: name |> System.get_env(to_string(default)) |> String.to_integer()

  defp env_list(name, default),
    do: name |> System.get_env(default) |> String.split(":", trim: true) |> Enum.map(&from_root/1)
end
