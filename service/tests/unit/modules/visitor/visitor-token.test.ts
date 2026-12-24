import jwt from "jsonwebtoken";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthGuard } from "@/common/guards/auth.guard";
import { signVisitorToken, verifyVisitorToken } from "@/modules/visitor/visitor-token";

const SECRET = "test-secret-with-at-least-32-characters";

beforeEach(() => {
  vi.stubEnv("VISITOR_TOKEN_SECRET", SECRET);
});

describe("visitor token", () => {
  it("round-trips the visitor id", () => {
    expect(verifyVisitorToken(signVisitorToken("visitor_a"))).toBe("visitor_a");
  });

  it.each([
    ["another secret", () => jwt.sign({}, "x".repeat(40), { subject: "visitor_a", issuer: "atoms-demo" })],
    ["another issuer", () => jwt.sign({}, SECRET, { subject: "visitor_a", issuer: "other" })],
    ["no signature", () => jwt.sign({}, "", { subject: "visitor_a", issuer: "atoms-demo", algorithm: "none" })],
    ["an expired token", () => jwt.sign({}, SECRET, { subject: "visitor_a", issuer: "atoms-demo", expiresIn: -1 })],
  ])("rejects %s", (_name, make) => {
    expect(verifyVisitorToken(make())).toBeNull();
  });

  it("refuses to run with a weak secret", () => {
    vi.stubEnv("VISITOR_TOKEN_SECRET", "short");
    expect(() => signVisitorToken("visitor_a")).toThrow("32");
  });
});

describe("AuthGuard", () => {
  const context = (authorization?: string) => {
    const req: { headers: Record<string, string | undefined>; user?: unknown } = { headers: { authorization } };
    return { req, ctx: { getHandler: vi.fn(), getClass: vi.fn(), switchToHttp: () => ({ getRequest: () => req }) } as never };
  };
  const guard = (isPublic: boolean, user: { id: string } | null) =>
    new AuthGuard({ getAllAndOverride: () => isPublic } as never, { user: { findUnique: vi.fn().mockResolvedValue(user) } } as never);

  it("attaches the visitor from a valid token", async () => {
    const { req, ctx } = context(`Bearer ${signVisitorToken("visitor_a")}`);
    await expect(guard(false, { id: "visitor_a" }).canActivate(ctx)).resolves.toBe(true);
    expect(req.user).toEqual({ id: "visitor_a" });
  });

  it("rejects missing tokens and deleted visitors, and lets public routes through", async () => {
    await expect(guard(false, null).canActivate(context().ctx)).rejects.toMatchObject({ status: 401 });
    await expect(guard(false, null).canActivate(context(`Bearer ${signVisitorToken("gone")}`).ctx)).rejects.toMatchObject({ status: 401 });
    await expect(guard(true, null).canActivate(context().ctx)).resolves.toBe(true);
  });
});
