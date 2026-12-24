import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { loadBootstrapEnv, resolveBootstrapEnvPath } from "@/lib/bootstrap-env";

describe("loadBootstrapEnv", () => {
  it("reads the repo-root .env in every environment", () => {
    expect(resolveBootstrapEnvPath("/repo/service", {})).toBe("/repo/.env");
    expect(resolveBootstrapEnvPath("/repo/service", { NODE_ENV: "production" })).toBe("/repo/.env");
  });

  it("honors an explicit runtime env file", () => {
    expect(resolveBootstrapEnvPath("/repo/service", { ATOMS_ENV_FILE: "../custom.env" })).toBe("/repo/custom.env");
  });

  it("keeps process env values when the selected env file is absent", () => {
    const env: NodeJS.ProcessEnv = {
      ANTHROPIC_AUTH_TOKEN: "pm2-token",
      ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
      CLAUDE_CODE_USE_BEDROCK: "0",
      HARNESS_CLAUDE_VIA_OPENROUTER: "1",
    };
    const warnings: unknown[][] = [];

    const result = loadBootstrapEnv({
      env,
      envFilePath: "/tmp/atoms-bootstrap-env-missing/.env.test.local",
      warn: (...args) => warnings.push(args),
    });

    expect(result.status).toBe("missing");
    expect(warnings).toEqual([]);
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe("pm2-token");
    expect(env.ANTHROPIC_BASE_URL).toBe("https://openrouter.ai/api");
    expect(env.CLAUDE_CODE_USE_BEDROCK).toBe("0");
    expect(env.HARNESS_CLAUDE_VIA_OPENROUTER).toBe("1");
  });

  it("loads an existing env file with dotenv semantics without overriding shell env", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "atoms-bootstrap-env-"));
    const envFilePath = path.join(dir, ".env.test.local");
    writeFileSync(envFilePath, ["ANTHROPIC_AUTH_TOKEN=local-token", "ANTHROPIC_BASE_URL='https://openrouter.ai/api'", "APP_ENV=local", ""].join("\n"));
    const env: NodeJS.ProcessEnv = {
      ANTHROPIC_AUTH_TOKEN: "stale-token",
      ANTHROPIC_MODEL: "stale-model",
      APP_ENV: "shell",
    };

    try {
      const result = loadBootstrapEnv({ env, envFilePath });

      expect(result.status).toBe("loaded");
      expect(env.ANTHROPIC_AUTH_TOKEN).toBe("stale-token");
      expect(env.ANTHROPIC_BASE_URL).toBe("https://openrouter.ai/api");
      expect(env.ANTHROPIC_MODEL).toBe("stale-model");
      expect(env.APP_ENV).toBe("shell");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
