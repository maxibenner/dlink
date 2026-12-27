defmodule Dlink.OggOpusTest do
  use ExUnit.Case, async: true

  alias Dlink.OggOpus
  import Dlink.OggFixture

  test "exactly 30 seconds uses 1500 frames plus one for encoder lookahead" do
    pages =
      for n <- 1..30, into: headers() do
        page(n + 1, 0, n * 50 * 960, List.duplicate(packet(), 50))
      end

    last = 312 + 480_000 * 3
    assert OggOpus.valid?(pages <> page(32, 4, last, [packet()]))
    refute OggOpus.valid?(pages <> page(32, 4, last + 3, [packet()]))
    refute OggOpus.valid?(pages <> page(32, 4, last, [packet(), packet()]))
  end

  test "a single sample is valid; EOS can trim only a fraction of the final packet" do
    for granule <- [315, 960] do
      assert OggOpus.valid?(headers() <> page(2, 4, granule, [packet()]))
    end

    for granule <- [0, 309, 312, 313, 959, 963, 1272] do
      refute OggOpus.valid?(headers() <> page(2, 4, granule, [packet()]))
    end

    refute OggOpus.valid?(headers() <> page(2, 4, 960, [packet(), packet()]))
  end

  test "checks each page CRC, truncation, missing EOS and trailing streams" do
    data = message()

    for offset <- [22, byte_size(page(0, 2, 0, [head()])) + 22, byte_size(data) - 1] do
      refute OggOpus.valid?(flip(data, offset))
    end

    for n <- 0..(byte_size(data) - 1) do
      refute OggOpus.valid?(binary_part(data, 0, n))
    end

    refute OggOpus.valid?(data <> data)
    refute OggOpus.valid?(data <> <<0>>)
    refute OggOpus.valid?(headers() <> page(2, 0, 960, [packet()]))
  end

  test "requires the exact identification header and a bounded, single OpusTags packet" do
    first = page(0, 2, 0, [head()])
    second = page(1, 0, 0, [tags()])
    audio = page(2, 4, 960, [packet()])

    for n <- 0..18 do
      refute OggOpus.valid?(page(0, 2, 0, [flip(head(), n)]) <> second <> audio)
    end

    for bad <- [page(0, 0, 0, [head()]), page(0, 2, 1, [head()]), page(0, 2, 0, [head(), tags()])] do
      refute OggOpus.valid?(bad <> second <> audio)
    end

    for bad <- [
          page(1, 0, 0, [tags(), ""]),
          page(1, 0, 0, ["OpusTags"]),
          page(1, 0, 0, [<<"OpusTags", 0::32, 1::little-32, 0xFFFFFFFF::32>>]),
          page(1, 0, 1, [tags()]),
          page(1, 0, 0, [tags()], 12)
        ] do
      refute OggOpus.valid?(first <> bad <> audio)
    end

    tag =
      <<"OpusTags", 0::32, 1::little-32, 260::little-32, "NOTE=", :binary.copy("a", 255)::binary>>

    assert OggOpus.valid?(first <> page(1, 0, 0, [tag]) <> audio)
  end

  test "checks flags, serial, sequence, packet lacing and cumulative granules" do
    next = page(3, 4, 1272, [packet()])
    assert OggOpus.valid?(headers() <> page(2, 0, 960, [packet()]) <> next)

    for bad <- [
          page(2, 0, 959, [packet()]),
          page(2, 0, 960, [packet()], 123),
          page(3, 0, 960, [packet()]),
          page(2, 1, 960, [packet()]),
          page(2, 2, 960, [packet()]),
          page(2, 4, 960, [packet()]),
          page(2, 0, 0, [])
        ] do
      refute OggOpus.valid?(headers() <> bad <> next)
    end

    <<a::binary-size(29), b>> = packet()
    refute OggOpus.valid?(headers() <> page(2, 4, 1272, [a, <<b>> <> packet()]))
    refute OggOpus.valid?(headers() <> page(2, 4, 51 * 960, List.duplicate(packet(), 51)))
  end

  test "checks mono, duration and frame lengths, including padded and multi-frame TOCs" do
    valid = fn packet -> OggOpus.valid?(headers() <> page(2, 4, 960, [packet])) end

    for toc <- [0x48, 0x68, 0xB8] do
      assert valid.(<<toc, 0::232>>)
    end

    assert valid.(<<0x42, 14, 0::224>>)
    assert valid.(<<0x43, 2, 0::224>>)
    assert valid.(<<0x43, 0x82, 10, 0::216>>)

    for toc <- [0x4C, 0x40, 0x50, 0x41] do
      refute valid.(<<toc, 0::232>>)
    end

    refute valid.(<<0x42, 29, 0::224>>)
    refute valid.(<<0x43, 0x82, 255, 0::216>>)
    refute valid.(<<0xBB, 0x41, 28, 0::216>>)
    refute valid.(<<0xBB, 2, 0::224>>)
  end

  defp flip(data, offset) do
    <<prefix::binary-size(offset), b, tail::binary>> = data
    <<prefix::binary, Bitwise.bxor(b, 1), tail::binary>>
  end
end
