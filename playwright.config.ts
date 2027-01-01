import { existsSync, readFileSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

const envFile = "qa/.env.json";
if (!existsSync(envFile)) throw new Error("Run `npm run qa:up` first.");
const env = JSON.parse(readFileSync(envFile, "utf8")) as Record<string, string>;
// The suite writes and deletes data: never let it near a hosted project.
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(env.NEXT_PUBLIC_SUPABASE_URL)) {
  throw new Error("QA suite only runs against a local Supabase.");
}
// Blank out anything a developer's .env.local could supply for real services.
Object.assign(process.env, env, { GEMINI_API_KEY: "", DATABASE_URL: "", SUPABASE_DB_PASSWORD: "" });

const chromium = "/opt/pw-browsers/chromium";

export default defineConfig({
  testDir: "qa/specs",
  outputDir: "qa/artifacts/results",
  globalSetup: "./qa/lib/clean.ts",
  globalTeardown: "./qa/lib/clean.ts",
  workers: 4,
  retries: 0, // a retry would hide race conditions
  timeout: 60_000,
  reporter: [["list"], ["json", { outputFile: "qa/artifacts/results.json" }]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:3100",
    screenshot: "only-on-failure",
    trace: process.env.QA_TRACE ? "retain-on-failure" : "off",
    launchOptions: {
      ...(existsSync(chromium) ? { executablePath: chromium } : {}),
      // The browser can reach this machine and nothing else.
      args: ["--proxy-server=direct://", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
    },
  },
  webServer: {
    command: "npx next build && npx next start -p 3100 -H 127.0.0.1",
    url: "http://127.0.0.1:3100/auth/login",
    timeout: 240_000,
    reuseExistingServer: !process.env.CI,
  },
});
