# Dlink

## Voice messages

Deploy the server, browser assets and ESP32 firmware together. Both web clients share `priv/static/src`. The Web Audio microphone requires HTTPS or localhost. Set both client IDs in the UI to the same IDs configured on the devices. The hosted app uses `priv/static/src/main.js`; `html_client/main.js` targets local development. Serve the latter with `python3 -m http.server 5000 --bind 127.0.0.1 --directory html_client`.

The `/v1/:owner/inbox` routes and guard are unchanged. Owner IDs use letters, digits, `_`, `-` and optional internal dot separators. Keep the inbox directory on persistent writable storage. `GET /inbox` (under `/v1/:owner`) returns a JSON boolean. Under that same path:

- `POST /message` takes raw `audio/ogg` (optionally `codecs=opus`) with a known `Content-Length`, not multipart, JSON or HTTP/1 chunked transfer. It acknowledges `{"to": "…", "bytes": 47464}` after an atomic replacement. Limit: 49,152 bytes. Invalid audio, oversize bodies and wrong media types return 422, 413 and 415 respectively, without replacing an existing message.
- `GET /message` returns the exact Ogg bytes. Existing RIFF/WAVE files stored with the old `.ogg` extension are served as `audio/wav` for browser playback. New WAV uploads are not supported.
- `DELETE /message` returns a JSON boolean indicating whether a file was removed.

Both encoders take 16 kHz signed 16-bit mono PCM. They emit 12 kbps CBR Opus (30 bytes per 20 ms packet), with up to 50 packets per Ogg page. The profile uses one stream, OpusHead v1, gain/mapping 0, 312 pre-skip ticks and EOS at `312 + 3 × input samples` on the 48 kHz clock. The 30-second limit gives 1,501 packets including lookahead and 47,464 bytes with the standard DLink tags. The server validates framing, duration and page checksums without transcoding.

The browser encoder is local: `libopus-wasm@0.5.2` under `priv/static/src/vendor`, with its license and libopus notices. No CDN or encoder service is required. Run `mix test` for the protocol and endpoints, and `node --test test/browser_*.mjs` (modern Node; FFmpeg for the independent decode check) for client and codec tests.

## Pushover notifications (optional)

Set these environment variables on the server and restart it:

- `PUSHOVER_OWNER_ID`: the recipient's full Dlink client ID, including the guard secret. Matching is exact and case-sensitive.
- `PUSHOVER_APP_TOKEN`: the API token from [registering a Pushover application](https://pushover.net/apps/build).
- `PUSHOVER_USER_KEY`: your user key from the [Pushover dashboard](https://pushover.net/).

Each successful upload to that inbox, including a replacement, triggers a background notification. Delivery is best-effort and does not affect the upload. Leave any of the three variables unset or blank to disable notifications.

**Listen and reply** opens the hosted communicator at `https://<PHX_HOST>/?recipient=…` (production default: `dlink.maximilianbenner.com`). The query value is the SHA-256 fingerprint of the recipient's full ID, not the ID containing the guard secret. Pushover receives neither the full ID nor the audio.

Save both client IDs in the browser that opens Pushover links. The link selects the matching A or B inbox and downloads its current message. If neither ID matches, the app asks you to set them first. Tap to play, then tap to delete the message and check the other inbox before recording a reply. Opening the link alone never plays, deletes, or records audio.

## Development

To start your Phoenix server:

* Run `mix setup` to install and setup dependencies
* Start Phoenix endpoint with `mix phx.server` or inside IEx with `iex -S mix phx.server`

Now you can visit [`localhost:4000`](http://localhost:4000) from your browser.

Ready to run in production? Please [check our deployment guides](https://hexdocs.pm/phoenix/deployment.html).

## Learn more

* Official website: https://www.phoenixframework.org/
* Guides: https://hexdocs.pm/phoenix/overview.html
* Docs: https://hexdocs.pm/phoenix
* Forum: https://elixirforum.com/c/phoenix-forum
* Source: https://github.com/phoenixframework/phoenix
