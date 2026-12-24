import { describe, expect, it } from "vitest";
import { canonicalizeProductIdentity } from "@/lib/agentIdentity";

describe("openAtom workspace identities", () => {
  it.each(["Atoms", "openatom", "openAtom"])("displays %s sessions with current branding and specialist names", (name) => {
    const saved = { name, role: "Studio", initial: "X", color: "#111111" };
    expect(canonicalizeProductIdentity({ ...saved, key: "planner" }).name).toBe("openAtom");
    expect(canonicalizeProductIdentity({ ...saved, key: "lead" })).toMatchObject({ name: "Mike", initial: "M" });
    expect(canonicalizeProductIdentity({ ...saved, key: "impl" })).toMatchObject({ name: "Alex", initial: "A" });
    expect(canonicalizeProductIdentity({ ...saved, key: "studio-system" }).name).toBe("openAtom");
  });
});
