import { expect, it } from "vitest";
import config from "../next.config";

it("keeps the preview rewrite open past the 230s client deadline", () => {
  expect(config.experimental?.proxyTimeout ?? 30_000).toBeGreaterThan(230_000);
});
