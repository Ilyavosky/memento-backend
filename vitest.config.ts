import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    env: {
      NODE_ENV: "test",
      SUPABASE_URL: "http://127.0.0.1:54321",
      SUPABASE_ANON_KEY: "anon-test-key",
      SUPABASE_SERVICE_ROLE_KEY: "service-test-key",
      MONGODB_URI: "mongodb://127.0.0.1:27017",
      R2_ACCOUNT_ID: "test-account",
      R2_ACCESS_KEY_ID: "test-access",
      R2_SECRET_ACCESS_KEY: "test-secret",
      R2_BUCKET: "test-bucket",
      GEMINI_API_KEY: "gemini-test-key",
      SHOTSTACK_API_KEY: "shotstack-test-key",
    },
  },
});
