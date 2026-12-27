defmodule Dlink.Inbox do
  @moduledoc "One atomically replaced message per authorized owner."

  def lookup(owner) do
    if byte_size(owner) <= 251 and owner =~ ~r/\A[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\z/ do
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
          File.rename(tmp, path)
        end
      after
        File.rm(tmp)
      end
    end
  end

  def delete(%{path: path}) do
    case File.rm(path) do
      :ok -> {:ok, true}
      {:error, :enoent} -> {:ok, false}
      error -> error
    end
  end
end
