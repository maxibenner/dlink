defmodule DlinkWeb.Plugs.NotificationAccess do
  @behaviour Plug
  import Plug.Conn

  @impl Plug
  def init(opts), do: opts

  @impl Plug
  def call(conn, _) do
    role = conn.assigns.notification_role
    recipient = conn.path_params["recipient"]

    with ["Bearer " <> token] <- get_req_header(conn, "authorization"),
         {:ok, owner, digest} <- Dlink.NotificationLink.resolve(token, recipient, role) do
      # Run the same owner guard and inbox validation as a regular request.
      conn = %{conn | path_params: Map.put(conn.path_params, "owner", owner)}
      assign(conn, :message_digest, digest)
    else
      {:error, :no_partner} -> reject(conn, 409, "no_partner")
      _ -> reject(conn, 401, "invalid_link")
    end
  end

  defp reject(conn, status, reason) do
    conn |> put_status(status) |> Phoenix.Controller.json(%{error: reason}) |> halt()
  end
end
