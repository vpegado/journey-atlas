defmodule JourneyAtlasHost.Handlers do
  @moduledoc """
  This repository's guards and side effects, for J-014 to J-018. Journey files refer to them by
  name, and validation fails on a name that is missing here. Guards are pure functions of the
  context.
  """
  alias JourneyAtlas.Util

  @email ~r/^[^@\s]+@[^@\s]+\.[^@\s]+$/
  # Above this many kronor a month, the simulated screening asks for a person to look.
  @kyc_review_monthly 250_000
  # J-018's sample mailbox: the mailbox lives in the instance's context, starting from this.
  @mail_folders ~w(inbox sent archive trash)
  @mailbox [
    %{"id" => "m-1", "folder" => "inbox", "from" => "Ada Lind", "to" => "Kim Berg", "subject" => "Lunch on Friday?", "date" => "2026-12-14", "unread" => true, "body" => "Hi Kim,\n\nAre you free for lunch on Friday? The new place on the square has a vegetarian special.\n\nAda"},
    %{"id" => "m-2", "folder" => "inbox", "from" => "Northbank", "to" => "Kim Berg", "subject" => "Your December statement is ready", "date" => "2026-12-12", "unread" => true, "body" => "Your statement for December is ready to read in the app.\n\nThis message was sent automatically."},
    %{"id" => "m-3", "folder" => "inbox", "from" => "Bo Ek", "to" => "Kim Berg", "subject" => "Invoice 2026-118 is paid", "date" => "2026-12-10", "unread" => false, "body" => "Thanks, the payment arrived today.\n\nBest regards,\nBo"},
    %{"id" => "m-4", "folder" => "inbox", "from" => "Journey Atlas", "to" => "Kim Berg", "subject" => "Welcome to your mailbox", "date" => "2026-12-01", "unread" => false, "body" => "Folders are beside your messages. Open a message to read it, then archive or delete it.\n\nThis is a sample mailbox: nothing in it is sent anywhere."},
    %{"id" => "m-5", "folder" => "sent", "from" => "Kim Berg", "to" => "Ada Lind", "subject" => "Project kick-off", "date" => "2026-12-09", "unread" => false, "body" => "Hi Ada,\n\nThe kick-off is on Monday at 10. I have booked the big room.\n\nKim"},
    %{"id" => "m-6", "folder" => "sent", "from" => "Kim Berg", "to" => "Bo Ek", "subject" => "Quote for the website", "date" => "2026-12-03", "unread" => false, "body" => "Hi Bo,\n\nHere is the quote we talked about. It is valid until the end of the month.\n\nKim"},
    %{"id" => "m-7", "folder" => "archive", "from" => "City Theatre", "to" => "Kim Berg", "subject" => "Your tickets for Saturday", "date" => "2026-11-20", "unread" => false, "body" => "Thank you for your order. Your two tickets are attached.\n\nDoors open at 18:30."},
    %{"id" => "m-8", "folder" => "archive", "from" => "Parcel Service", "to" => "Kim Berg", "subject" => "Your parcel has been delivered", "date" => "2026-11-15", "unread" => false, "body" => "Your parcel was delivered to your mailbox at 14:12."},
    %{"id" => "m-9", "folder" => "trash", "from" => "Prize Desk", "to" => "Kim Berg", "subject" => "You have won a cruise!", "date" => "2026-11-02", "unread" => true, "body" => "Click here to claim your prize.\n\nThis offer ends today."}
  ]

  def guards do
    %{
      # The conformance suite's J-910 and J-911. See "Guards and side effects for J-910" in engines/README.md.
      "signedInRecently" => fn _ctx, session ->
        session != nil and session.signed_in_at != nil and System.system_time(:millisecond) - session.signed_in_at < 3000
      end,
      "signedInStrongly" => fn _ctx, session -> session != nil and session.level == "strong" end,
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
      "explanationIsComplete" => fn ctx -> filled?(ctx, "explanation.origin") and filled?(ctx, "explanation.details") end,
      "draftIsComplete" => fn ctx -> filled?(ctx, "mail.draft.to") and filled?(ctx, "mail.draft.subject") end,
      "folderIsSent" => fn ctx -> Util.get_path(ctx, "mail.folder") == "sent" end,
      "folderIsArchive" => fn ctx -> Util.get_path(ctx, "mail.folder") == "archive" end,
      "folderIsTrash" => fn ctx -> Util.get_path(ctx, "mail.folder") == "trash" end
    }
  end

  @doc "Side effects return {:ok, result_to_merge} or {:error, reason}."
  def services do
    %{
      # The conformance suite's J-910: signs in whoever the form names, which only a test may do.
      "conformance.signIn" => fn ctx, session ->
        case ctx["level"] do
          "slow" -> Process.sleep(100)
          "too-slow" -> Process.sleep(1000)
          _ -> :ok
        end

        if session,
          do: {:ok, %{"signedIn" => true}, sign_in: %{user: ctx["who"], level: ctx["level"]}},
          else: {:error, "sessions are off"}
      end,
      "conformance.signOut" => fn _ctx, session -> if session, do: {:ok, %{}, sign_out: true}, else: {:ok, %{}} end,
      # The conformance suite's J-921: changes the share of the journey its context names, which only a test may do.
      "conformance.release" => fn ctx ->
        release = JourneyAtlas.Engine.release(ctx["journey"], share: ctx["share"], by: ctx["by"], reason: ctx["reason"])
        changes = for c <- release.changes, do: %{"share" => c.share, "by" => c.by, "reason" => c.reason}
        result = for {k, v} <- Map.delete(release, :changes), into: %{"changes" => changes}, do: {to_string(k), v}
        {:ok, %{"result" => result}}
      end,
      # The conformance suite's J-916: erases whoever its context names, which only a test may do.
      "conformance.erase" => fn ctx ->
        target = if ctx["user"], do: [user: ctx["user"]], else: [instance: ctx["instance"]]
        %{erased: erased, postponed: postponed} = JourneyAtlas.Engine.erase(target)
        kept = for p <- postponed, do: Map.new(p, fn {k, v} -> {to_string(k), v} end)
        {:ok, %{"result" => %{"erased" => erased, "postponed" => kept}}}
      end,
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
      "bankid.collect" => &bankid_collect/2,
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
      "aml.report" => fn _ctx -> {:ok, %{"amlCase" => %{"status" => "reported"}}} end,
      "mail.archive" => fn ctx ->
        with :ok <- mail_available(ctx), messages = mailbox(ctx), {:ok, message} <- opened(ctx, messages) do
          {:ok, %{"mail" => %{"messages" => Enum.map(messages, &if(&1 == message, do: %{&1 | "folder" => "archive"}, else: &1))}}}
        end
      end,
      # Moves a message to the trash, or deletes it for good when it is there already.
      "mail.delete" => fn ctx ->
        with :ok <- mail_available(ctx), messages = mailbox(ctx), {:ok, message} <- opened(ctx, messages) do
          kept =
            if message["folder"] == "trash",
              do: Enum.reject(messages, &(&1 == message)),
              else: Enum.map(messages, &if(&1 == message, do: %{&1 | "folder" => "trash"}, else: &1))

          {:ok, %{"mail" => %{"messages" => kept}}}
        end
      end,
      # Files the draft in Sent, from whoever is identified, and shows that folder.
      "mail.send" => fn ctx ->
        with :ok <- mail_available(ctx) do
          messages = mailbox(ctx)
          next = Enum.reduce(messages, 0, fn m, acc -> max(acc, mail_number(m["id"])) end) + 1
          text = fn path ->
            case Util.get_path(ctx, path) do
              value when is_binary(value) -> String.trim(value)
              _ -> ""
            end
          end

          sent = %{
            "id" => "m-#{next}",
            "folder" => "sent",
            "from" => if(filled?(ctx, "identity.name"), do: text.("identity.name"), else: "Kim Berg"),
            "to" => text.("mail.draft.to"),
            "subject" => text.("mail.draft.subject"),
            "date" => Date.utc_today() |> Date.to_iso8601(),
            "unread" => false,
            "body" => text.("mail.draft.body")
          }

          {:ok, %{"mail" => %{"messages" => messages ++ [sent], "folder" => "sent", "draft" => nil}}}
        end
      end,
      "mail.discard" => fn _ctx -> {:ok, %{"mail" => %{"draft" => nil}}} end
    }
  end

  @doc """
  Context data providers: J-018's mailbox, and the conformance suite's J-902. See "Guards and side
  effects for J-018" and "Providers for J-902" in engines/README.md.
  """
  def providers do
    %{
      "mail.mailbox" => fn ctx ->
        messages = mailbox(ctx)
        chosen = Util.get_path(ctx, "mail.folder")
        folder = if chosen in @mail_folders, do: chosen, else: "inbox"
        signed_in = if filled?(ctx, "identity.name"), do: "yes", else: "no"
        {:ok, %{"mail" => %{"messages" => messages, "folder" => folder, "list" => listing(messages, folder), "unread" => unread_by_folder(messages), "signedIn" => signed_in}}}
      end,
      # Opens the message mail.open names, and marks it read.
      "mail.message" => fn ctx ->
        messages = mailbox(ctx)

        with {:ok, message} <- opened(ctx, messages) do
          messages = Enum.map(messages, &if(&1 == message, do: %{&1 | "unread" => false}, else: &1))
          {:ok, %{"mail" => %{"messages" => messages, "message" => Map.delete(message, "unread"), "unread" => unread_by_folder(messages)}}}
        end
      end,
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

  # Who approves the order, by scenario, and the id their session signs in with: a real service
  # would look up the customer the personal number belongs to.
  @bankid_person {"test-testsson",
                  %{"personalNumber" => "190001010000", "name" => "Test Testsson", "givenName" => "Test", "surname" => "Testsson"}}
  @bankid_other {"prov-provsson",
                 %{"personalNumber" => "190001020000", "name" => "Prov Provsson", "givenName" => "Prov", "surname" => "Provsson"}}

  defp bankid_collect(ctx, session) do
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
        bankid_collect(put_in(ctx, ["bankid", "scenario"], "complete"), session)

      scenario in @bankid_failures ->
        {:ok, %{"bankid" => %{"polls" => polls, "status" => "failed", "hintCode" => scenario, "qr" => nil}}}

      polls == 2 ->
        {:ok, %{"bankid" => %{"polls" => polls, "status" => "pending", "hintCode" => "userSign", "qr" => qr}}}

      true ->
        {user, identity} = if scenario == "otherPerson", do: @bankid_other, else: @bankid_person
        done = %{"bankid" => %{"polls" => polls, "status" => "complete", "hintCode" => nil, "qr" => nil}, "identity" => identity}

        cond do
          session == nil ->
            {:ok, done}

          # A session keeps its user, so say so rather than fail without a reason.
          session.user not in [nil, user] ->
            {:ok, %{"bankid" => %{"polls" => polls, "status" => "failed", "hintCode" => "otherUser", "qr" => nil}}}

          true ->
            {:ok, done, sign_in: %{user: user, level: "bankid"}}
        end
    end
  end

  # The simulated mail service, for J-018. See "Guards and side effects for J-018" in engines/README.md.
  defp mailbox(ctx) do
    case Util.get_path(ctx, "mail.messages") do
      messages when is_list(messages) -> messages
      _ -> @mailbox
    end
  end

  # The message mail.open names, or a failure when there is none.
  defp opened(ctx, messages) do
    id = Util.get_path(ctx, "mail.open")

    case Enum.find(messages, &(&1["id"] == id)) do
      nil -> {:error, "there is no message \"#{id}\""}
      message -> {:ok, message}
    end
  end

  defp mail_number("m-" <> n) do
    case Integer.parse(n) do
      {number, ""} -> number
      _ -> 0
    end
  end

  defp mail_number(_), do: 0

  defp mail_available(ctx) do
    if Util.get_path(ctx, "mail.scenario") == "error", do: {:error, "the mail service did not answer"}, else: :ok
  end

  # A folder's messages as the list shows them: newest first, then by id.
  defp listing(messages, folder) do
    messages
    |> Enum.filter(&(&1["folder"] == folder))
    |> Enum.sort_by(& &1["id"])
    |> Enum.sort_by(& &1["date"], :desc)
    |> Enum.map(fn m ->
      %{"id" => m["id"], "title" => if(folder == "sent", do: m["to"], else: m["from"]), "subtitle" => m["subject"],
        "text" => m["body"] |> String.split() |> Enum.join(" "), "date" => m["date"], "unread" => m["unread"]}
    end)
  end

  defp unread_by_folder(messages) do
    Map.new(@mail_folders, fn f -> {f, Enum.count(messages, &(&1["folder"] == f and &1["unread"] == true))} end)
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
