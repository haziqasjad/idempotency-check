import { defineConfig } from "@playwright/test";

// API tests only: no browsers are needed.
export default defineConfig({
  testDir: "test/playwright",
  reporter: process.env.CI ? [["list"], ["junit", { outputFile: "playwright-report/junit.xml" }]] : "list",
});
