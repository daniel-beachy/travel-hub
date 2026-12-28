import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts"],
    environment: "node",
    testTimeout: 20000,
    // Building the demo takes 5 to 10 seconds on a busy machine; the default for setup is 10.
    hookTimeout: 20000,
  },
});
