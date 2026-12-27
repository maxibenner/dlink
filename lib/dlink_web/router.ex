defmodule DlinkWeb.Router do
  use DlinkWeb, :router

  pipeline :api do
    plug CORSPlug, origin: "http://localhost:5000"
    plug :accepts, ["json", "oga", "wav"]
    plug DlinkWeb.Plugs.GuardSecret
  end

  pipeline :notification do
    plug DlinkWeb.Plugs.NotificationAccess
  end

  pipeline :public do
    plug :accepts, ["html"]
  end

  scope "/", DlinkWeb do
    pipe_through :public

    get "/", RootController, :show
  end

  scope "/", DlinkWeb do
    pipe_through :api

    get "/health", HealthController, :show
  end

  scope "/v1/notification/:recipient", DlinkWeb do
    pipe_through [:notification, :api]

    scope "/recipient/inbox", assigns: %{notification_role: :recipient} do
      get "/", MessageController, :status
      get "/message", MessageController, :download
      delete "/message", MessageController, :delete
    end

    scope "/partner/inbox", assigns: %{notification_role: :partner} do
      get "/", MessageController, :status
      post "/message", MessageController, :upload
    end
  end

  scope "/v1", DlinkWeb do
    pipe_through :api
    # Message inbox status
    get "/:owner/inbox", MessageController, :status
    # CRUD for messages
    get "/:owner/inbox/message", MessageController, :download
    post "/:owner/inbox/message", MessageController, :upload
    delete "/:owner/inbox/message", MessageController, :delete
  end
end
