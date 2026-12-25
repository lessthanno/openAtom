import { expect, it } from "vitest";
import { capacityDenied } from "@/modules/app/publish/capacity";

it("recognizes provider capacity refusals", () => {
  expect(capacityDenied("organization is limited to 3 machines")).toBe(true);
  expect(capacityDenied("Machine limit exceeded")).toBe(true);
  expect(capacityDenied("network failed")).toBe(false);
});
