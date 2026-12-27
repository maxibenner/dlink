import Config

config :dlink, data_root: Path.join(System.tmp_dir!(), "dlink-test-#{System.pid()}")

# We don't run a server during test. If one is required,
# you can enable the server option below.
config :dlink, DlinkWeb.Endpoint,
  http: [ip: {127, 0, 0, 1}, port: 4002],
  secret_key_base: "/gpwEXqpCf4GmSkAHwoheu7k/96cKsS6aoMML+zeprB97R3tziHTzq49CG+wklqK",
  server: false

# Print only warnings and errors during test
config :logger, level: :warning

# Initialize plugs at runtime for faster test compilation
config :phoenix, :plug_init_mode, :runtime
