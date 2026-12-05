/**
 * Playwright config for the e2e suite. Runs the real Next.js dev server on
 * 127.0.0.1:3100 against the team's real Supabase project (values from
 * .env.local, read the same way scripts/seed-demo.mjs reads it), with ILMU
 * mocked by e2e/ilmu-mock.mjs so no real model call is made.
 *
 * Safety: the throwaway user in global setup is created and deleted with the
 * service-role key; the suite never touches anyone else's data. The remote
 * guard in global-setup.mjs refuses to run against a non-localhost Supabase
 * unless E2E_ALLOW_REMOTE=1 is set (the npm script sets it).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

function loadEnvLocal() {
  try {
    for (const line of readFileSync(resolve(process.cwd(), ".env.local"), "utf8").split("\n")) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      // trim: Next.js trims env values itself, so a stray leading space in
      // .env.local must not end up in the key the e2e setup uses
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
    }
  } catch {}
}

loadEnvLocal();

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";

export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  workers: 1,
  retries: 0,
  globalSetup: "./e2e/global-setup.mjs",
  globalTeardown: "./e2e/global-teardown.mjs",
  use: { channel: "chrome", baseURL: "http://127.0.0.1:3100" },
  webServer: [
    {
      command: "node e2e/ilmu-mock.mjs",
      url: "http://127.0.0.1:4010/__calls",
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: "npx next dev -p 3100",
      url: "http://127.0.0.1:3100/login",
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        ILMU_BASE_URL: "http://127.0.0.1:4010/v1",
        ILMU_API_KEY: "e2e-fake",
        ILMU_MODEL_PRIMARY: "ilmu-glm-5.3-flash",
        ILMU_MODEL_FALLBACK: "ilmu-glm-5.3-flash",
        NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
        SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",
        // channels: the mock serves the Instagram Graph API too; a fixed
        // made-up 32-byte base64 secret for sealing and state signing
        INSTAGRAM_API_URL: "http://127.0.0.1:4010/v26.0",
        META_APP_ID: "e2e-app",
        META_APP_SECRET: "e2e-secret",
        INSTAGRAM_LOGIN_URL: "http://127.0.0.1:4010/insta-login",
        CONNECTION_SECRET: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
        // the mock serves the WeChat iLink bot API too (getupdates /
        // notifystart), so the WeChat sync never leaves the machine
        ILINK_API_URL: "http://127.0.0.1:4010",
        // the mock serves the Kapso message history too; a fixed made-up
        // webhook secret signs the e2e events (hex HMAC-SHA256 of the body)
        KAPSO_API_URL: "http://127.0.0.1:4010",
        KAPSO_API_KEY: "e2e-kapso-api-key",
        KAPSO_WEBHOOK_SECRET: "e2e-kapso-webhook-secret",
        APP_BASE_URL: "http://127.0.0.1:3100",
      },
    },
  ],
  reporter: [["list"]],
});
