import { app } from "../src/worker/index.ts";

// Bun's native fetch honors the host HTTPS proxy; production still runs on workerd.
const bindings = {
  ENVIRONMENT: "development",
  GOOGLE_MAPS_API_KEY: process.env.GOOGLE_MAPS_API_KEY ?? "",
  WALK_OR_WAIT_DEMO_MODE: process.env.WALK_OR_WAIT_DEMO_MODE ?? "false",
  TYPESAFE_API_KEY: process.env.TYPESAFE_API_KEY ?? "",
};

export default {
  hostname: "127.0.0.1",
  port: 8787,
  fetch: (request: Request) => app.fetch(request, bindings),
};
