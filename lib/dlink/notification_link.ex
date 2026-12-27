defmodule Dlink.NotificationLink do
  @moduledoc "Temporary access to one incoming message and its reply destination."

  alias DlinkWeb.Endpoint

  @salt "Dlink notification v1"
  @max_age 24 * 60 * 60

  def url(config, sender, message) do
    recipient = fingerprint(config.owner_id)
    partner = Map.get(config, :partner_id) || sender
    reply_to = if valid_partner?(partner, config.owner_id), do: partner
    digest = :crypto.hash(:sha256, message)
    link = build_url(recipient, digest, reply_to)

    # Pushover caps supplementary URLs at 512 characters. Preserve playback
    # even when an unusually long sender ID would exceed that limit.
    if byte_size(link) <= 512, do: link, else: build_url(recipient, digest, nil)
  end

  defp build_url(recipient, digest, reply_to) do
    token = Phoenix.Token.encrypt(Endpoint, @salt, {recipient, digest, reply_to})

    # The fragment stays out of HTTP request URLs and access logs.
    Endpoint.url() <> "/?recipient=#{recipient}#access=#{token}"
  end

  def resolve(token, recipient, role) do
    with %{owner_id: owner} <- Application.get_env(:dlink, :pushover),
         ^recipient <- fingerprint(owner),
         {:ok, {^recipient, digest, partner}} <-
           Phoenix.Token.decrypt(Endpoint, @salt, token, max_age: @max_age) do
      case role do
        :recipient -> {:ok, owner, digest}
        :partner when is_nil(partner) -> {:error, :no_partner}
        :partner -> {:ok, partner, nil}
      end
    else
      _ -> {:error, :invalid_link}
    end
  end

  defp valid_partner?(id, owner) do
    is_binary(id) and id != owner and Dlink.Inbox.valid_owner?(id) and
      String.contains?(id, Application.fetch_env!(:dlink, :guard_secret))
  end

  defp fingerprint(id), do: :crypto.hash(:sha256, id) |> Base.encode16(case: :lower)
end
