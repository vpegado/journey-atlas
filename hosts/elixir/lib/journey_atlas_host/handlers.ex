defmodule JourneyAtlasHost.Handlers do
  @moduledoc """
  This repository's guards and side effects, for J-014 to J-017. Journey files refer to them by
  name, and validation fails on a name that is missing here. Guards are pure functions of the
  context.
  """
  alias JourneyAtlas.Util

  @email ~r/^[^@\s]+@[^@\s]+\.[^@\s]+$/
  # Above this many kronor a month, the simulated screening asks for a person to look.
  @kyc_review_monthly 250_000

  def guards do
    %{
      "clientIsValid" => fn ctx ->
        name = Util.get_path(ctx, "client.name")
        email = Util.get_path(ctx, "client.email")
        is_binary(name) and String.trim(name) != "" and is_binary(email) and Regex.match?(@email, email)
      end,
      "invoiceHasLines" => fn ctx ->
        lines = Util.get_path(ctx, "invoice.lines")
        is_list(lines) and lines != []
      end,
      "invoiceIsComplete" => fn ctx ->
        amount = Util.get_path(ctx, "invoice.amount")
        due = Util.get_path(ctx, "invoice.dueDate")
        is_number(amount) and amount > 0 and is_binary(due) and due != ""
      end,
      "bankidComplete" => fn ctx -> Util.get_path(ctx, "bankid.status") == "complete" end,
      "bankidFailed" => fn ctx -> Util.get_path(ctx, "bankid.status") == "failed" end,
      "customerIsComplete" => fn ctx ->
        Enum.all?(~w(occupation address postalCode city taxCountry), &filled?(ctx, "customer." <> &1))
      end,
      "usageIsComplete" => fn ctx ->
        monthly = Util.get_path(ctx, "customer.monthlyIncoming")
        filled?(ctx, "customer.purpose") and filled?(ctx, "customer.sourceOfFunds") and is_number(monthly) and monthly >= 0
      end,
      "pepRoleGiven" => fn ctx -> filled?(ctx, "customer.pepRole") end,
      "screeningCleared" => fn ctx -> Util.get_path(ctx, "screening.status") == "cleared" end,
      "screeningNeedsReview" => fn ctx -> Util.get_path(ctx, "screening.status") == "review" end,
      "explanationIsComplete" => fn ctx -> filled?(ctx, "explanation.origin") and filled?(ctx, "explanation.details") end
    }
  end

  @doc "Side effects return {:ok, result_to_merge} or {:error, reason}."
  def services do
    %{
      # Stand-in for the invoicing service.
      "invoices.send" => fn ctx ->
        email = to_string(Util.get_path(ctx, "client.email") || "")

        if String.ends_with?(email, "@fail.example"),
          do: {:error, "invoicing service rejected the invoice"},
          else: {:ok, %{"invoice" => %{"status" => "sent"}}}
      end,
      "bankid.auth" => fn _ctx ->
        order_ref = uuid()
        qr_start_token = uuid()

        {:ok,
         %{
           "bankid" => %{
             "orderRef" => order_ref,
             "qrStartToken" => qr_start_token,
             "polls" => 0,
             "status" => "pending",
             "hintCode" => "outstandingTransaction",
             "qr" => bankid_qr(order_ref, qr_start_token, 0)
           },
           "identity" => nil
         }}
      end,
      "bankid.collect" => &bankid_collect/1,
      "bankid.cancel" => fn _ctx ->
        {:ok, %{"bankid" => %{"status" => "cancelled", "hintCode" => nil, "qr" => nil}}}
      end,
      # The simulated screening and case services, for J-016 and J-017. See "Guards and side
      # effects for J-016 and J-017" in engines/README.md.
      "kyc.screen" => fn ctx ->
        monthly = Util.get_path(ctx, "customer.monthlyIncoming")
        monthly = if is_number(monthly), do: monthly, else: 0

        case Util.get_path(ctx, "screening.scenario") || "auto" do
          "error" ->
            {:error, "the screening service did not answer"}

          "match" ->
            {:ok, %{"screening" => %{"status" => "match"}}}

          _ ->
            review = filled?(ctx, "customer.pepRole") or monthly > @kyc_review_monthly
            {:ok, %{"screening" => %{"status" => if(review, do: "review", else: "cleared")}}}
        end
      end,
      "aml.submit" => fn ctx ->
        if Util.get_path(ctx, "amlCase.scenario") == "error",
          do: {:error, "the case service did not answer"},
          else: {:ok, %{"amlCase" => %{"status" => "submitted", "caseId" => "AML-" <> Base.encode16(:crypto.strong_rand_bytes(4))}}}
      end,
      "aml.report" => fn _ctx -> {:ok, %{"amlCase" => %{"status" => "reported"}}} end
    }
  end

  @doc "Context data providers for the conformance suite's J-902. See \"Providers for J-902\" in engines/README.md."
  def providers do
    %{
      "conformance.count" => fn ctx ->
        if ctx["mode"] == "fail-start",
          do: {:error, "the count failed"},
          else: {:ok, %{"loaded" => %{"count" => (Util.get_path(ctx, "loaded.count") || 0) + 1}}}
      end,
      "conformance.check" => fn ctx ->
        if ctx["mode"] == "fail",
          do: {:error, "the check failed"},
          else: {:ok, %{"loaded" => %{"checked" => true}}}
      end
    }
  end

  # The simulated BankID service. See "Guards and side effects for J-015" in engines/README.md.
  @bankid_key "journey-atlas-bankid-simulator"
  # The "slow" scenario's second poll takes this long, which is longer than any timeout the tests set.
  @bankid_slow_ms 60_000
  @bankid_failures ~w(userCancel expiredTransaction startFailed certificateErr)

  defp hmac(key, text), do: :crypto.mac(:hmac, :sha256, key, text) |> Base.encode16(case: :lower)

  defp bankid_qr(order_ref, qr_start_token, polls) do
    time = Integer.to_string(polls * 2)
    "bankid.#{qr_start_token}.#{time}.#{hmac(hmac(@bankid_key, order_ref), time)}"
  end

  defp bankid_collect(ctx) do
    order_ref = to_string(Util.get_path(ctx, "bankid.orderRef") || "")
    qr_start_token = to_string(Util.get_path(ctx, "bankid.qrStartToken") || "")
    polls = (Util.get_path(ctx, "bankid.polls") || 0) + 1
    scenario = Util.get_path(ctx, "bankid.scenario") || "complete"
    qr = bankid_qr(order_ref, qr_start_token, polls)

    cond do
      polls == 1 ->
        {:ok, %{"bankid" => %{"polls" => polls, "status" => "pending", "hintCode" => "outstandingTransaction", "qr" => qr}}}

      scenario == "error" ->
        {:error, "the BankID service did not answer"}

      scenario == "slow" ->
        Process.sleep(@bankid_slow_ms)
        bankid_collect(put_in(ctx, ["bankid", "scenario"], "complete"))

      scenario in @bankid_failures ->
        {:ok, %{"bankid" => %{"polls" => polls, "status" => "failed", "hintCode" => scenario, "qr" => nil}}}

      polls == 2 ->
        {:ok, %{"bankid" => %{"polls" => polls, "status" => "pending", "hintCode" => "userSign", "qr" => qr}}}

      true ->
        {:ok,
         %{
           "bankid" => %{"polls" => polls, "status" => "complete", "hintCode" => nil, "qr" => nil},
           "identity" => %{
             "personalNumber" => "190001010000",
             "name" => "Test Testsson",
             "givenName" => "Test",
             "surname" => "Testsson"
           }
         }}
    end
  end

  defp filled?(ctx, path) do
    value = Util.get_path(ctx, path)
    is_binary(value) and String.trim(value) != ""
  end

  # A random version 4 UUID.
  defp uuid do
    <<a::48, _::4, b::12, _::2, c::62>> = :crypto.strong_rand_bytes(16)
    <<a::48, 4::4, b::12, 2::2, c::62>>
    |> Base.encode16(case: :lower)
    |> then(fn h -> Enum.join([binary_part(h, 0, 8), binary_part(h, 8, 4), binary_part(h, 12, 4), binary_part(h, 16, 4), binary_part(h, 20, 12)], "-") end)
  end
end
