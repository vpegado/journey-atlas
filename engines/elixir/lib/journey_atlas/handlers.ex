defmodule JourneyAtlas.Handlers do
  @moduledoc """
  Named guards and side effects. Journey files refer to these by name, and validation fails on
  a name that is missing here. Guards are pure functions of the context.
  """
  alias JourneyAtlas.Util

  @email ~r/^[^@\s]+@[^@\s]+\.[^@\s]+$/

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
      end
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
      end
    }
  end
end
