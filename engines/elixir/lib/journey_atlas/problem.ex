defmodule JourneyAtlas.Problem do
  @moduledoc "An RFC 9457 problem, raised by the engine and rendered by the router."
  defexception [:status, :slug, :title, :detail, extra: %{}]

  @impl true
  def message(%{title: title, detail: detail}), do: "#{title}: #{detail}"

  def new(status, slug, title, detail, extra \\ %{}),
    do: %__MODULE__{status: status, slug: slug, title: title, detail: detail, extra: extra}

  def to_map(%__MODULE__{} = p) do
    %{"type" => "https://atlas.example.com/problems/#{p.slug}", "title" => p.title, "status" => p.status}
    |> then(&if(p.detail, do: Map.put(&1, "detail", p.detail), else: &1))
    |> Map.merge(p.extra)
  end
end
