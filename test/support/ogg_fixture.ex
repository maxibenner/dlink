defmodule Dlink.OggFixture do
  import Bitwise

  def head, do: <<"OpusHead", 1, 1, 312::little-16, 16_000::little-32, 0, 0, 0>>
  def tags, do: <<"OpusTags", 5::little-32, "DLink", 0::32>>

  # A 20 ms mono CELT silence frame with Opus code 3 padding to 30 bytes.
  def packet, do: <<0xBB, 0x41, 25, 0xFF, 0xFE, 0::200>>

  def headers, do: page(0, 2, 0, [head()]) <> page(1, 0, 0, [tags()])
  def message, do: headers() <> page(2, 4, 1272, [packet(), packet()])

  def page(seq, flags, granule, packets, serial \\ 0x10203040) do
    laces =
      for p <- packets, into: "" do
        :binary.copy(<<255>>, div(byte_size(p), 255)) <> <<rem(byte_size(p), 255)>>
      end

    header = <<"OggS", 0, flags, granule::little-64, serial::little-32, seq::little-32>>
    body = <<byte_size(laces), laces::binary, IO.iodata_to_binary(packets)::binary>>
    crc = checksum(<<header::binary, 0::32, body::binary>>)
    <<header::binary, crc::little-32, body::binary>>
  end

  defp checksum(data) do
    for <<byte <- data>>, reduce: 0 do
      crc ->
        Enum.reduce(1..8, bxor(crc, byte <<< 24), fn _, n ->
          if n >= 0x8000_0000, do: bxor(n <<< 1, 0x1_04C1_1DB7), else: n <<< 1
        end)
    end
  end
end
