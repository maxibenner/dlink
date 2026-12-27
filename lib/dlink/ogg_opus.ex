defmodule Dlink.OggOpus do
  @moduledoc "Validates the single-stream, 12 kbps Ogg Opus profile used by DLink."

  import Bitwise

  @max_bytes 49_152
  @pre_skip 312
  @head <<"OpusHead", 1, 1, @pre_skip::little-16, 16_000::little-32, 0::16, 0>>
  @packet_bytes 30
  @packet_ticks 960
  @max_granule @pre_skip + 30 * 48_000

  def max_bytes, do: @max_bytes

  def valid?(data) when is_binary(data) and byte_size(data) <= @max_bytes do
    with {serial, 2, 0, <<19>>, @head, rest} <- page(data, 0),
         {^serial, 0, 0, laces, tags, rest} <- page(rest, 1),
         true <- single_packet?(laces) and tags?(tags) do
      audio?(rest, serial, 2, 0)
    else
      _ -> false
    end
  end

  def valid?(_), do: false

  defp page(
         <<"OggS", 0, flags, granule::little-64, serial::little-32, sequence::little-32,
           crc::little-32, count, laces::binary-size(count), body::binary>> = data,
         sequence
       ) do
    size = Enum.sum(:binary.bin_to_list(laces))

    with <<packet_data::binary-size(size), rest::binary>> <- body,
         true <- checksum(binary_part(data, 0, 27 + count + size)) == crc do
      {serial, flags, granule, laces, packet_data, rest}
    else
      _ -> :error
    end
  end

  defp page(_, _), do: :error

  # Ogg uses an unreflected CRC, with the checksum field set to zero.
  defp checksum(<<header::binary-size(22), _::32, tail::binary>>) do
    page = <<header::binary, 0::32, tail::binary>>

    for <<bit::1 <- page>>, reduce: 0 do
      crc ->
        shifted = crc <<< 1 &&& 0xFFFF_FFFF
        if crc >>> 31 == bit, do: shifted, else: bxor(shifted, 0x04C1_1DB7)
    end
  end

  defp single_packet?(<<255, rest::binary>>), do: single_packet?(rest)
  defp single_packet?(<<_>>), do: true
  defp single_packet?(_), do: false

  defp tags?(
         <<"OpusTags", n::little-32, _vendor::binary-size(n), count::little-32, rest::binary>>
       ),
       do: comments?(count, rest)

  defp tags?(_), do: false

  defp comments?(0, _padding), do: true

  defp comments?(count, <<n::little-32, _comment::binary-size(n), rest::binary>>),
    do: comments?(count - 1, rest)

  defp comments?(_, _), do: false

  defp audio?(data, serial, sequence, packets) do
    with {^serial, flags, granule, laces, body, rest} <- page(data, sequence),
         count when count in 1..50 <- byte_size(laces),
         total when total <= 1501 <- packets + count,
         true <- laces == :binary.copy(<<@packet_bytes>>, count) and packets?(body) do
      decoded = total * @packet_ticks

      case flags do
        0 -> granule == decoded and audio?(rest, serial, sequence + 1, total)
        4 -> rest == "" and end_granule?(granule, decoded)
        _ -> false
      end
    else
      _ -> false
    end
  end

  # Granules are at 48 kHz. Only the final packet may have end padding.
  defp end_granule?(granule, decoded) do
    granule > @pre_skip and granule <= @max_granule and rem(granule - @pre_skip, 3) == 0 and
      granule > decoded - @packet_ticks and granule <= decoded
  end

  defp packets?(""), do: true

  defp packets?(<<config::5, 0::1, code::2, data::binary-size(29), rest::binary>>) do
    # RFC 6716 TOC: SILK, hybrid and CELT frame durations in 48 kHz ticks.
    ticks =
      cond do
        config < 12 -> elem({480, 960, 1920, 2880}, rem(config, 4))
        config < 16 -> elem({480, 960}, rem(config, 2))
        true -> elem({120, 240, 480, 960}, rem(config, 4))
      end

    framing?(code, ticks, data) and packets?(rest)
  end

  defp packets?(_), do: false

  defp framing?(0, 960, _), do: true
  # Code 1 needs two equal frames, impossible in 29 bytes. All sizes fit in one byte.
  defp framing?(2, 480, <<size, rest::binary>>), do: size <= byte_size(rest)

  # In a 30-byte packet the padding length occupies either zero or one byte.
  defp framing?(
         3,
         ticks,
         <<vbr::1, padded::1, count::6, padding::size(padded)-unit(8), frames::binary>>
       )
       when count * ticks == @packet_ticks do
    size = byte_size(frames) - padding

    if vbr == 0 do
      size >= 0 and rem(size, count) == 0
    else
      sizes = binary_part(frames, 0, count - 1)
      count - 1 + Enum.sum(:binary.bin_to_list(sizes)) <= size
    end
  end

  defp framing?(_, _, _), do: false
end
