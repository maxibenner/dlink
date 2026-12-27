defmodule Dlink.Pushover do
  @moduledoc "Best-effort notifications for a single configured inbox."

  require Logger

  @url "https://api.pushover.net/1/messages.json"

  def notify(owner, sender, message) do
    case Application.get_env(:dlink, :pushover) do
      %{owner_id: ^owner} = config ->
        case Task.Supervisor.start_child(__MODULE__.Supervisor, fn ->
               deliver(config, sender, message)
             end) do
          {:ok, _pid} -> :ok
          {:error, _} -> Logger.warning("Could not start Pushover notification")
        end

      _ ->
        :ok
    end
  catch
    :exit, _ -> Logger.warning("Pushover supervisor unavailable")
  end

  defp deliver(config, sender, message) do
    form = [
      token: config.app_token,
      user: config.user_key,
      title: "Dlink",
      message: "You have a new voice message.",
      url: Dlink.NotificationLink.url(config, sender, message),
      url_title: "Listen and reply"
    ]

    request = Req.new(Map.get(config, :req_options, []))

    case Req.post(request,
           url: @url,
           form: form,
           redirect: false,
           retry: false,
           connect_options: [timeout: 3_000],
           receive_timeout: 5_000
         ) do
      {:ok, %{status: 200, body: %{"status" => 1}}} ->
        :ok

      {:ok, %{status: status}} ->
        Logger.warning("Pushover rejected notification (HTTP #{status})")

      {:error, _} ->
        Logger.warning("Pushover request failed")
    end
  end
end
