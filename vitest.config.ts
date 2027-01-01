import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: {
        configPath: "./wrangler.jsonc",
      },
      miniflare: {
        bindings: {
          ENVIRONMENT: "test",
          WALK_OR_WAIT_DEMO_MODE: "true",
          GOOGLE_MAPS_API_KEY: "synthetic-test-key-never-live",
        },
      },
    }),
  ],
  test: {
    include: ["tests/worker/**/*.test.ts", "tests/integration/**/*.test.ts"],
  },
});
