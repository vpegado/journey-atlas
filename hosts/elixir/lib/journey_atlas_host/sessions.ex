defmodule JourneyAtlasHost.Sessions do
  @moduledoc """
  Who a request comes from, when a gateway in front of the engine has checked it: the gateway signs
  the Journey-Session header with a secret it shares with this host. See "Sessions and access" in
  engines/README.md.
  """

  @doc "The engine's `:identify`, for the secret."
  def signed_header(secret),
    do: fn conn -> conn |> Plug.Conn.get_req_header("journey-session") |> List.first() |> read(secret) end

  @doc "The caller a header names, or nil when it is missing, expired or not signed with the secret."
  def read(header, secret, now \\ System.system_time(:second)) do
    with [payload, signature] <- String.split(header || "", "."),
         {:ok, given} <- Base.decode16(signature, case: :mixed),
         true <- Plug.Crypto.secure_compare(given, :crypto.mac(:hmac, :sha256, secret, payload)),
         %{"session" => session, "exp" => exp} = caller when is_number(exp) and exp > now <-
           payload |> Base.url_decode64!(padding: false) |> JSON.decode!() do
      %{session: session, user: caller["user"], key: caller["key"]}
    else
      _ -> nil
    end
  end
end
