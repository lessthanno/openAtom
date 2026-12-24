import { describe, expect, it } from "vitest";
import { buildFlyAppPublicUrl, loadAppRuntimeEnv, rewriteFlyDevUrl } from "@/lib/app-runtime";

const base = { E2B_API_KEY: "e2b", E2B_TEMPLATE_ID: "template", OPENROUTER_API_KEY: "or" } as NodeJS.ProcessEnv;

describe("loadAppRuntimeEnv", () => {
  it("uses OpenRouter's Anthropic endpoint by default", () => {
    expect(loadAppRuntimeEnv(base)).toMatchObject({
      ANTHROPIC_AUTH_TOKEN: "or",
      ANTHROPIC_BASE_URL: "https://openrouter.ai/api",
      FLY_PUBLIC_APPS_DOMAIN: "fly.dev",
    });
  });

  it.each(["E2B_API_KEY", "E2B_TEMPLATE_ID", "OPENROUTER_API_KEY"])("names %s when it is missing", (key) => {
    expect(() => loadAppRuntimeEnv({ ...base, [key]: "" })).toThrow(key);
  });
});

describe("published app urls", () => {
  it("defaults to fly.dev and honors a custom domain", () => {
    expect(buildFlyAppPublicUrl("demo")).toBe("https://demo.fly.dev");
    expect(rewriteFlyDevUrl("https://demo.fly.dev/a?b=1", "demo", "apps.example.com")).toBe("https://demo.apps.example.com/a?b=1");
  });
});
