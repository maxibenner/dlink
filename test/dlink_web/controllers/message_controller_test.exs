defmodule DlinkWeb.MessageControllerTest do
  use DlinkWeb.ConnCase

  import Dlink.OggFixture

  @owner "alice-test-key_1"
  @inbox "/v1/#{@owner}/inbox"
  @message @inbox <> "/message"

  setup do
    dir =
      Path.join(System.tmp_dir!(), "dlink-#{Base.url_encode64(:crypto.strong_rand_bytes(12))}")

    :ok = File.mkdir(dir)
    on_exit(fn -> File.rm_rf!(dir) end)

    for {key, value} <- [data_root: dir, guard_secret: "test-key"] do
      old = Application.fetch_env!(:dlink, key)
      Application.put_env(:dlink, key, value)
      on_exit(fn -> Application.put_env(:dlink, key, old) end)
    end

    {:ok, dir: dir, path: Path.join(dir, @owner <> ".ogg")}
  end

  test "round-trips the exact Opus bytes; status and delete return booleans", %{
    conn: conn,
    path: path
  } do
    refute json_response(get(conn, @inbox), 200)
    assert json_response(get(conn, @message), 404) == %{"error" => "not_found"}
    data = message()

    upload =
      conn
      |> put_req_header("content-type", ~s(audio/ogg; codecs="opus"))
      |> put_req_header("content-length", to_string(byte_size(data)))
      |> post(@message <> "?owner=someone-else", data)

    assert json_response(upload, 200) == %{"to" => @owner, "bytes" => byte_size(data)}
    assert File.read!(path) == data
    assert json_response(get(conn, @inbox), 200) == true

    download = conn |> put_req_header("accept", "audio/ogg; codecs=opus") |> get(@message)
    assert_audio(download, "audio/ogg", data)
    assert json_response(delete(conn, @message), 200) == true
    assert json_response(delete(conn, @message), 200) == false
    assert json_response(get(conn, @inbox), 200) == false
  end

  describe "Pushover notifications" do
    setup %{conn: conn} do
      test_pid = self()

      plug = fn req ->
        {:ok, body, req} = read_body(req)
        send(test_pid, {:pushover, req.method, request_url(req), URI.decode_query(body)})
        Req.Test.json(req, %{status: 1})
      end

      Application.put_env(:dlink, :pushover, %{
        owner_id: @owner,
        app_token: "app-token",
        user_key: "user-key",
        req_options: [plug: plug]
      })

      on_exit(fn -> Application.delete_env(:dlink, :pushover) end)
      {:ok, conn: put_req_header(conn, "content-type", "audio/ogg")}
    end

    test "notification works without saved IDs and replies to the uploading client", %{
      conn: conn,
      dir: dir
    } do
      sender = "bob-test-key"
      {auth, base} = notification(conn |> put_req_header("x-dlink-sender", sender))
      inbox = base <> "/recipient/inbox"
      partner = base <> "/partner/inbox"
      assert json_response(get(auth, inbox), 200)
      assert_audio(get(auth, inbox <> "/message"), "audio/ogg", message())
      assert json_response(delete(auth, inbox <> "/message"), 200)
      refute json_response(get(auth, partner), 200)
      reply = post(auth, partner <> "/message?owner=someone-else", message())
      assert json_response(reply, 200) == %{"to" => "partner", "bytes" => byte_size(message())}
      assert File.read!(Path.join(dir, sender <> ".ogg")) == message()
    end

    test "a fixed server partner supports devices without a sender header", %{
      conn: conn,
      dir: dir
    } do
      config = Application.fetch_env!(:dlink, :pushover)
      Application.put_env(:dlink, :pushover, Map.put(config, :partner_id, "fixed-test-key"))
      {auth, base} = notification(conn)
      assert post(auth, base <> "/partner/inbox/message", message()).status == 200
      assert File.read!(Path.join(dir, "fixed-test-key.ogg")) == message()
    end

    test "restricts invalid and incomplete links and protects replacement messages", %{
      conn: conn,
      path: path
    } do
      {auth, base} = notification(conn)
      inbox = base <> "/recipient/inbox"
      assert get(conn, inbox).status == 401
      assert get(put_req_header(conn, "authorization", "Bearer bad"), inbox).status == 401
      assert get(auth, "/v1/notification/other/recipient/inbox").status == 401
      assert get(auth, base <> "/partner/inbox").status == 409
      assert_audio(get(auth, inbox <> "/message"), "audio/ogg", message())
      replacement = headers() <> page(2, 4, 960, [packet()])
      notification(conn, replacement)
      assert get(auth, inbox <> "/message").status == 410
      assert delete(auth, inbox <> "/message").status == 410
      assert File.read!(path) == replacement
    end

    defp notification(conn, data \\ message()) do
      assert json_response(post(conn, @message, data), 200)["to"] == @owner
      assert_receive {:pushover, "POST", "https://api.pushover.net/1/messages.json", form}, 1_000
      recipient = "3a4d10dda0abc652ecbd84bf64e07c9d6dbea96b78c2d668cc470bb5a0249cf4"
      "access=" <> token = URI.parse(form["url"]).fragment
      refute form["url"] =~ "test-key"

      assert form == %{
               "token" => "app-token",
               "user" => "user-key",
               "title" => "Dlink",
               "message" => "You have a new voice message.",
               "url" => DlinkWeb.Endpoint.url() <> "/?recipient=#{recipient}#access=#{token}",
               "url_title" => "Listen and reply"
             }

      auth =
        conn
        |> delete_req_header("x-dlink-sender")
        |> put_req_header("authorization", "Bearer " <> token)

      {auth, "/v1/notification/#{recipient}"}
    end

    test "ignores other inboxes and failed uploads", %{conn: conn} do
      other = "/v1/#{@owner}-other/inbox/message?owner=#{@owner}"
      assert post(conn, other, message()).status == 200
      assert post(conn, @message, "bad audio").status == 422
      refute_receive {:pushover, _, _, _}
    end

    @tag capture_log: true
    test "a Pushover timeout does not affect the upload", %{conn: conn, path: path} do
      test_pid = self()

      plug = fn req ->
        send(test_pid, {:attempted, self()})

        receive do
          :fail -> Req.Test.transport_error(req, :timeout)
        after
          2_000 -> raise "upload blocked on Pushover"
        end
      end

      config = Application.fetch_env!(:dlink, :pushover)
      Application.put_env(:dlink, :pushover, %{config | req_options: [plug: plug]})
      assert json_response(post(conn, @message, message()), 200)["to"] == @owner
      assert_receive {:attempted, worker}, 1_000
      ref = Process.monitor(worker)
      send(worker, :fail)
      assert_receive {:DOWN, ^ref, :process, ^worker, :normal}, 1_000
      assert File.read!(path) == message()
    end
  end

  test "the byte limit is inclusive and enforced independently of the declared length", %{
    conn: conn,
    path: path
  } do
    tag = tags() <> :binary.copy(<<0>>, 48_828 - byte_size(tags()))
    data = page(0, 2, 0, [head()]) <> page(1, 0, 0, [tag]) <> page(2, 4, 960, [packet()])
    assert byte_size(data) == 49_152
    conn = put_req_header(conn, "content-type", "audio/ogg;codecs=opus")
    assert json_response(post(conn, @message, data), 200)["bytes"] == 49_152

    for {length, body, status, code} <- [
          {nil, data <> "!", 413, "too_large"},
          {"10", data <> "!!", 413, "too_large"},
          {"49153", message(), 413, "too_large"},
          {"10", message(), 400, "invalid_content_length"},
          {"10bytes", message(), 400, "invalid_content_length"},
          {nil, "", 400, "empty_body"},
          {nil, "OggS-not-opus", 422, "invalid_ogg_opus"}
        ] do
      req = if length, do: put_req_header(conn, "content-length", length), else: conn
      assert json_response(post(req, @message, body), status) == %{"error" => code}
    end

    chunked = conn |> put_req_header("transfer-encoding", "chunked") |> post(@message, message())
    assert json_response(chunked, 411) == %{"error" => "length_required"}
    assert File.read!(path) == data
  end

  defmodule PartialReader do
    def read_req_body(%{req_body: {chunk, tail}} = state, _) do
      {:more, chunk, %{state | req_body: tail}}
    end

    def read_req_body(%{req_body: :timeout}, _),
      do: raise(Bandit.HTTPError, plug_status: :request_timeout)

    def read_req_body(%{req_body: :closed}, _), do: {:error, :closed}
    def read_req_body(state, opts), do: Plug.Adapters.Test.Conn.read_req_body(state, opts)
    defdelegate send_resp(state, status, headers, body), to: Plug.Adapters.Test.Conn
  end

  test "short reads must finish successfully and fit in the remaining budget", %{path: path} do
    conn = Plug.Test.conn(:post, @message) |> put_req_header("content-type", "audio/ogg")
    {_, state} = conn.adapter

    request = fn chunks ->
      conn = %{conn | adapter: {PartialReader, %{state | req_body: chunks}}}
      @endpoint.call(conn, @endpoint.init([]))
    end

    <<first::binary-size(10), last::binary>> = message()
    assert json_response(request.({first, last}), 200)["bytes"] == byte_size(message())
    assert json_response(request.({first, :timeout}), 408)["error"] == "timeout"
    assert json_response(request.({first, :closed}), 400)["error"] == "body_read_error"

    assert json_response(request.({first, :binary.copy(<<0>>, 49_152)}), 413)["error"] ==
             "too_large"

    assert File.read!(path) == message()
  end

  test "concurrent replacements commit only complete files", %{dir: dir, path: path} do
    messages = for n <- 1..8, do: headers() <> page(2, 4, 312 + n * 3, [packet()])

    messages
    |> Task.async_stream(fn data ->
      conn = build_conn() |> put_req_header("content-type", "audio/ogg") |> post(@message, data)
      conn.status
    end)
    |> Enum.each(fn result -> assert result == {:ok, 200} end)

    assert File.read!(path) in messages
    assert File.ls!(dir) == [@owner <> ".ogg"]
  end

  test "does not parse or method-override non-audio requests, even malformed JSON", %{
    conn: conn,
    path: path
  } do
    File.write!(path, message())

    for {type, body} <- [
          {"audio/ogg; codecs=vorbis", message()},
          {"audio/ogg; codecs=", message()},
          {"application/json", "{"},
          {"application/json", ~s({"_method":"DELETE"})},
          {"application/x-www-form-urlencoded", "_method=DELETE"},
          {"audio/wav", "RIFF"}
        ] do
      req = conn |> put_req_header("content-type", type) |> post(@message, body)
      assert json_response(req, 415) == %{"error" => "unsupported_media_type"}
    end

    assert json_response(post(conn, @message), 415)["error"] == "unsupported_media_type"
    assert File.read!(path) == message()
  end

  test "guard stays in force and unsafe file names never reach storage", %{conn: conn, dir: dir} do
    for {key, status} <- [
          {"unknown", 403},
          {"test-key%2Fchild", 400},
          {"..%5Ctest-key", 400},
          {"test-key%00", 400}
        ] do
      inbox = "/v1/#{key}/inbox"
      path = inbox <> "/message"
      upload = conn |> put_req_header("content-type", "audio/ogg") |> post(path, message())

      for resp <- [get(conn, inbox), get(conn, path), delete(conn, path), upload] do
        assert json_response(resp, status) == %{"error" => "invalid_owner"}
      end
    end

    assert File.ls!(dir) == []
  end

  test "legacy WAV remains playable and recoverable after a rejected replacement", %{
    conn: conn,
    path: path
  } do
    pcm = :binary.copy(<<0, 0>>, 40_000)

    wav =
      <<"RIFF", 80_036::little-32, "WAVEfmt ", 16::little-32, 1::little-16, 1::little-16,
        16_000::little-32, 32_000::little-32, 2::little-16, 16::little-16, "data",
        80_000::little-32, pcm::binary>>

    File.write!(path, wav)

    upload =
      conn
      |> put_req_header("content-type", "audio/ogg")
      |> post(@message, binary_part(wav, 0, 44))

    assert json_response(upload, 422)["error"] == "invalid_ogg_opus"
    assert_audio(conn |> put_req_header("accept", "audio/wav") |> get(@message), "audio/wav", wav)
    assert File.read!(path) == wav
  end

  test "does not serve or delete corrupt stored data or follow symlinks", %{
    conn: conn,
    path: path
  } do
    File.write!(path, "OggS")
    assert json_response(get(conn, @message), 422)["error"] == "invalid_audio"
    assert json_response(get(conn, @inbox), 200) == true
    File.rename!(path, path <> ".original")
    File.ln_s!(path <> ".original", path)
    upload = conn |> put_req_header("content-type", "audio/ogg") |> post(@message, message())

    for resp <- [get(conn, @message), delete(conn, @message), upload] do
      assert json_response(resp, 500) == %{"error" => "storage_unavailable"}
    end

    assert File.read_link!(path) == path <> ".original"
    assert File.read!(path) == "OggS"
  end

  defp assert_audio(conn, type, data) do
    assert get_resp_header(conn, "content-type") == [type]
    assert get_resp_header(conn, "content-length") == [to_string(byte_size(data))]
    assert response(conn, 200) == data
  end
end
