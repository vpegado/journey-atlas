defmodule JourneyAtlas.Fixture do
  @moduledoc """
  A host of the engine's own, for its tests: a three-component design system, copy and two
  journeys, given as values rather than files, and a throwaway database on the local Postgres
  (engines/postgres.sh start), or on the server in DATABASE_URL.
  """

  def components do
    [
      %{
        "component" => "Page",
        "version" => "1.0.0",
        "props" => %{"title" => %{"type" => "text", "required" => true}},
        "children" => %{"allowed" => ["Field", "Action"]}
      },
      %{
        "component" => "Field",
        "version" => "2.0.0",
        "input" => %{"type" => "string"},
        "props" => %{
          "bind" => %{"type" => "string", "required" => true},
          "label" => %{"type" => "text", "required" => true},
          "required" => %{"type" => "boolean"}
        }
      },
      %{
        "component" => "Action",
        "version" => "1.1.0",
        "props" => %{
          "label" => %{"type" => "text", "required" => true},
          "action" => %{"type" => "action", "required" => true}
        }
      }
    ]
  end

  def copy do
    [
      %{
        "edit.title" => %{"en" => "Your name"},
        "name.label" => %{"en" => "Name"},
        "save" => %{"en" => "Save"},
        "review.title" => %{"en" => "Hello, {name}"},
        "send" => %{"en" => "Send"},
        "offline.title" => %{"en" => "The profile service is not answering"},
        "retry" => %{"en" => "Try again"},
        "done.title" => %{"en" => "Sent"},
        "waiting.title" => %{"en" => "Number {position} in the queue"},
        "cancel" => %{"en" => "Cancel"},
        "over.title" => %{"en" => "Over"}
      }
    ]
  end

  defp page(title, children \\ []) do
    title = if is_binary(title), do: %{"key" => title}, else: title
    node = %{"component" => "Page@1", "props" => %{"title" => title}}
    if children == [], do: node, else: Map.put(node, "children", children)
  end

  defp action(label, name),
    do: %{"component" => "Action", "props" => %{"label" => %{"key" => label}, "action" => name}}

  @doc "Edit a name, load the profile for it on review, then place an order."
  def order do
    %{
      "id" => "T-1",
      "name" => "Order",
      "version" => 1,
      "locales" => ["en"],
      "context" => %{"name" => %{}, "profile" => %{}, "order" => %{}},
      "machine" => %{
        "initial" => "edit",
        "states" => %{
          "edit" => %{
            "view" =>
              page("edit.title", [
                %{
                  "component" => "Field@2",
                  "props" => %{
                    "bind" => "name",
                    "label" => %{"key" => "name.label"},
                    "required" => true
                  }
                },
                action("save", "save")
              ]),
            "on" => %{"save" => "review"}
          },
          "review" => %{
            "load" => ["profile.lookup"],
            "onLoadError" => "offline",
            "view" =>
              page(%{"key" => "review.title", "args" => %{"name" => "profile.displayName"}}, [
                action("send", "send")
              ]),
            "on" => %{
              "send" => %{"target" => "done", "invoke" => "orders.place", "onError" => "edit"}
            }
          },
          "offline" => %{
            "view" => page("offline.title", [action("retry", "retry")]),
            "on" => %{"retry" => "review"}
          },
          "done" => %{"type" => "final", "outcome" => "success", "view" => page("done.title")}
        }
      }
    }
  end

  @doc "Loads a queue position on start, and a receipt when it times out after a second."
  def queue do
    %{
      "id" => "T-2",
      "name" => "Queue",
      "version" => 1,
      "locales" => ["en"],
      "context" => %{"queue" => %{}, "receipt" => %{}},
      "machine" => %{
        "initial" => "waiting",
        "anyState" => %{"expire" => %{"after" => "PT1S", "target" => "over"}},
        "states" => %{
          "waiting" => %{
            "load" => "queue.position",
            "view" =>
              page(%{"key" => "waiting.title", "args" => %{"position" => "queue.position"}}, [
                action("cancel", "cancel")
              ]),
            "on" => %{"cancel" => "over"}
          },
          "over" => %{
            "type" => "final",
            "outcome" => "abandoned",
            "load" => ["receipt.fetch"],
            "view" => page("over.title")
          }
        }
      }
    }
  end

  @doc "Calls T-1, and fetches a receipt when it returns, with nowhere to go when that fails."
  def caller do
    %{
      "id" => "T-4",
      "name" => "Caller",
      "version" => 1,
      "locales" => ["en"],
      "context" => %{"who" => %{}, "receipt" => %{}},
      "machine" => %{
        "initial" => "ready",
        "states" => %{
          "ready" => %{"view" => page("edit.title", [action("send", "order")]), "on" => %{"order" => "ordering", "cancel" => "over"}},
          "ordering" => %{
            "call" => %{
              "journey" => "T-1",
              "on" => %{"success" => %{"target" => "ordered", "context" => %{"who" => "name"}}},
              "onError" => "over"
            }
          },
          "ordered" => %{"type" => "final", "outcome" => "success", "load" => "receipt.fetch", "view" => page("done.title")},
          "over" => %{"type" => "final", "outcome" => "abandoned", "view" => page("over.title")}
        }
      }
    }
  end

  @root Path.expand("../../../..", __DIR__)

  @doc "A new, empty database, and the function that drops it."
  def throwaway_database do
    base =
      System.get_env("DATABASE_URL") ||
        "postgres://atlas@localhost/postgres?host=" <>
          URI.encode_www_form(Path.join(@root, "engines/.postgres"))

    name = "atlas_test_" <> Base.encode16(:crypto.strong_rand_bytes(4), case: :lower)

    admin = fn sql ->
      {:ok, conn} =
        Postgrex.start_link(JourneyAtlas.Store.connect_opts(with_database(base, "postgres")))

      Postgrex.query!(conn, sql, [])
      GenServer.stop(conn)
    end

    admin.("CREATE DATABASE #{name}")
    drop = fn -> admin.("DROP DATABASE #{name} WITH (FORCE)") end

    {with_database(base, name), drop}
  end

  defp with_database(url, name),
    do: url |> URI.parse() |> Map.put(:path, "/" <> name) |> URI.to_string()
end
