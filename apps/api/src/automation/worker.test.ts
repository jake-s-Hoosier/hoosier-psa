import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.js";

describe("automation worker configuration", () => {
  const env = { DATABASE_URL: "postgres://x@localhost/db", APP_ENV: "uat" };
  it("is off by default", () => {
    expect(loadConfig(env).AUTOMATION_WORKER_ENABLED).toBe(false);
  });
  it("needs a writable database and never runs in the shadow", () => {
    expect(() => loadConfig({ ...env, AUTOMATION_WORKER_ENABLED: "true" })).toThrow(/read_write/);
    expect(() =>
      loadConfig({
        ...env,
        APP_ENV: "shadow",
        AUTOMATION_WORKER_ENABLED: "true",
        DB_WRITE_MODE: "read_write",
      }),
    ).toThrow(/shadow/);
    expect(
      loadConfig({ ...env, AUTOMATION_WORKER_ENABLED: "true", DB_WRITE_MODE: "read_write" })
        .AUTOMATION_WORKER_ENABLED,
    ).toBe(true);
  });
});
