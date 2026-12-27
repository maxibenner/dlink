defmodule Dlink.Inbox do
  @moduledoc "One atomically replaced message per authorized owner."

  def valid_owner?(owner) do
    byte_size(owner) <= 251 and owner =~ ~r/\A[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\z/
  end

  def lookup(owner) do
    if valid_owner?(owner) do
      path = Path.join(Application.fetch_env!(:dlink, :data_root), owner <> ".ogg")

      case File.lstat(path) do
        {:ok, %{type: :regular}} -> {:ok, %{path: path, present?: true}}
        {:error, :enoent} -> {:ok, %{path: path, present?: false}}
        _ -> {:error, :storage_unavailable}
      end
    else
      {:error, :invalid_owner}
    end
  end

  def store(%{path: path}, data) do
    if Dlink.OggOpus.valid?(data), do: replace(path, data), else: {:error, :invalid_ogg_opus}
  end

  defp replace(path, data) do
    dir = Path.dirname(path)
    tmp = Path.join(dir, ".#{Base.encode16(:crypto.strong_rand_bytes(16))}.part")

    with :ok <- File.mkdir_p(dir),
         {:ok, fd} <- File.open(tmp, [:exclusive, :write, :binary, :raw, :sync]) do
      try do
        written = with :ok <- File.chmod(tmp, 0o600), do: :file.write(fd, data)
        closed = File.close(fd)

        with :ok <- written, :ok <- closed do
          locked(path, fn -> File.rename(tmp, path) end)
        end
      after
        File.rm(tmp)
      end
    end
  end

  # Serialize the digest check and removal with the final upload rename.
  defp locked(path, fun), do: :global.trans({{__MODULE__, path}, self()}, fun, [node()])

  def delete(%{path: path}, digest) when is_binary(digest) do
    locked(path, fn ->
      case File.read(path) do
        {:ok, data} ->
          if :crypto.hash(:sha256, data) == digest,
            do: remove(path),
            else: {:error, :message_replaced}

        {:error, :enoent} ->
          {:ok, false}

        error ->
          error
      end
    end)
  end

  def delete(%{path: path}, nil), do: remove(path)

  defp remove(path) do
    case File.rm(path) do
      :ok -> {:ok, true}
      {:error, :enoent} -> {:ok, false}
      error -> error
    end
  end
end
