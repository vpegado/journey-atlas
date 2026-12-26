defmodule JourneyAtlas.Releases do
  @moduledoc """
  Gradual release: which version of a journey a new instance starts on, while a candidate is loaded
  beside the current one. Every engine chooses alike; see "Gradual release" in engines/README.md.
  """

  # Shares are stored in hundredths of a percent, so they compare as whole numbers.
  @whole 10_000

  @doc "A share in percent as it is stored. Raises when it is not from 0 to 100 with at most two decimals."
  def stored_share(percent) do
    share = if is_number(percent) and percent >= 0 and percent <= 100, do: round(percent * 100)

    if share == nil or abs(percent * 100 - share) > 1.0e-6,
      do: raise(ArgumentError, "a share is a percentage from 0 to 100, with at most two decimals")

    share
  end

  @doc "A stored share in percent."
  def percent(share), do: if(rem(share, 100) == 0, do: div(share, 100), else: share / 100)

  @doc """
  Whether a key is among the share of keys that start on a journey's candidate. A key keeps its place
  while the share changes, so raising it only adds keys; another candidate places them anew.
  """
  def takes_candidate?(journey, version, key, share) do
    <<n::unsigned-big-32, _::binary>> = :crypto.hash(:sha256, "#{journey}@#{version}:#{key}")
    rem(n, @whole) < share
  end
end
