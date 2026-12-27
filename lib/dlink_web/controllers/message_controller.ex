defmodule DlinkWeb.MessageController do
  use DlinkWeb, :controller

  alias Dlink.{Inbox, OggOpus, Pushover}

  @max_bytes OggOpus.max_bytes()
  @ogg ~r/\A[ \t]*audio\/ogg[ \t]*(?:;[ \t]*codecs[ \t]*=[ \t]*(?:opus|"opus")[ \t]*)?\z/i

  plug :load_inbox

  defp load_inbox(conn, _) do
    case Inbox.lookup(conn.path_params["owner"]) do
      {:ok, inbox} -> assign(conn, :inbox, inbox)
      {:error, :invalid_owner} -> conn |> error(400, :invalid_owner) |> halt()
      {:error, :storage_unavailable} -> conn |> storage_error() |> halt()
    end
  end

  def status(conn, _), do: json(conn, conn.assigns.inbox.present?)

  def delete(conn, _) do
    case Inbox.delete(conn.assigns.inbox, conn.assigns[:message_digest]) do
      {:ok, deleted} -> json(conn, deleted)
      {:error, :message_replaced} -> error(conn, 410, :message_replaced)
      {:error, _} -> storage_error(conn)
    end
  end

  def upload(conn, _) do
    with [type] <- get_req_header(conn, "content-type"),
         true <- type =~ @ogg,
         [] <- get_req_header(conn, "content-encoding") do
      case get_req_header(conn, "transfer-encoding") do
        [] -> check_length(conn, get_req_header(conn, "content-length"))
        # Bandit's HTTP/1 chunked reader buffers the entire body, ignoring :length.
        _ -> error(conn, 411, :length_required)
      end
    else
      _ -> error(conn, 415, :unsupported_media_type)
    end
  end

  defp check_length(conn, []), do: read_upload(conn, nil, "")

  defp check_length(conn, [value]) do
    # Discard leading zeros and bound the integer conversion, too.
    case Regex.run(~r/\A0*([1-9][0-9]*|0)\z/, value) do
      [_, digits] when byte_size(digits) <= 5 ->
        length = String.to_integer(digits)

        if length <= @max_bytes,
          do: read_upload(conn, length, ""),
          else: error(conn, 413, :too_large)

      [_, _] ->
        error(conn, 413, :too_large)

      nil ->
        error(conn, 400, :invalid_content_length)
    end
  end

  defp check_length(conn, _), do: error(conn, 400, :invalid_content_length)

  defp read_upload(conn, expected, data) do
    remaining = @max_bytes - byte_size(data)
    opts = [length: remaining + 1, read_length: 16_384, read_timeout: 15_000]

    case read_chunk(conn, opts) do
      {_, chunk, conn} when byte_size(chunk) > remaining -> error(conn, 413, :too_large)
      {:more, "", conn} -> error(conn, 408, :timeout)
      {:more, chunk, conn} -> read_upload(conn, expected, data <> chunk)
      {:ok, chunk, conn} -> store(conn, expected, data <> chunk)
      {:error, reason} when reason in [:timeout, :request_timeout] -> error(conn, 408, :timeout)
      {:error, _} -> error(conn, 400, :body_read_error)
    end
  end

  # Bandit raises on an HTTP/1 read timeout instead of returning {:error, :timeout}.
  defp read_chunk(conn, opts) do
    read_body(conn, opts)
  rescue
    e in Bandit.HTTPError -> {:error, e.plug_status}
  end

  defp store(conn, expected, data) when expected != nil and expected != byte_size(data),
    do: error(conn, 400, :invalid_content_length)

  defp store(conn, _, ""), do: error(conn, 400, :empty_body)

  defp store(conn, _, data) do
    case Inbox.store(conn.assigns.inbox, data) do
      :ok ->
        owner = conn.path_params["owner"]
        Pushover.notify(owner, List.first(get_req_header(conn, "x-dlink-sender")), data)
        json(conn, %{to: conn.assigns[:notification_role] || owner, bytes: byte_size(data)})

      {:error, :invalid_ogg_opus} ->
        error(conn, 422, :invalid_ogg_opus)

      {:error, _} ->
        storage_error(conn)
    end
  end

  def download(conn, _) do
    case File.open(conn.assigns.inbox.path, [:read, :binary, :raw], &send_message(conn, &1)) do
      {:ok, conn} -> conn
      {:error, :enoent} -> error(conn, 404, :not_found)
      {:error, _} -> storage_error(conn)
    end
  end

  defp send_message(conn, fd) do
    case :file.pread(fd, 0, @max_bytes + 1) do
      {:ok, <<"RIFF", _::32, "WAVE", _::binary>>}
      when not is_map_key(conn.assigns, :message_digest) ->
        send_wav(conn, fd)

      {:ok, data} ->
        digest = conn.assigns[:message_digest]

        cond do
          digest && digest != :crypto.hash(:sha256, data) ->
            error(conn, 410, :message_replaced)

          OggOpus.valid?(data) ->
            conn |> audio_headers("audio/ogg", byte_size(data)) |> send_resp(200, data)

          true ->
            error(conn, 422, :invalid_audio)
        end

      :eof ->
        error(conn, 422, :invalid_audio)

      {:error, _} ->
        storage_error(conn)
    end
  end

  # Old WAV files can be much larger. Stream from the same open file even if
  # a concurrent upload replaces the owner's directory entry.
  defp send_wav(conn, fd) do
    case :file.position(fd, :eof) do
      {:ok, size} ->
        conn |> audio_headers("audio/wav", size) |> send_chunked(200) |> stream_wav(fd, 0)

      {:error, _} ->
        storage_error(conn)
    end
  end

  defp stream_wav(conn, fd, offset) do
    with {:ok, data} <- :file.pread(fd, offset, 64_000),
         {:ok, conn} <- chunk(conn, data) do
      stream_wav(conn, fd, offset + byte_size(data))
    else
      _ -> conn
    end
  end

  defp audio_headers(conn, type, size) do
    conn
    |> put_resp_content_type(type, nil)
    |> put_resp_header("content-length", Integer.to_string(size))
    |> put_resp_header("cache-control", "no-store, no-transform")
  end

  defp storage_error(conn), do: error(conn, 500, :storage_unavailable)
  defp error(conn, status, code), do: conn |> put_status(status) |> json(%{error: code})
end
