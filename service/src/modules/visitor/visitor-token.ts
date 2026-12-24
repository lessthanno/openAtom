import jwt from "jsonwebtoken";

const ISSUER = "atoms-demo";
const EXPIRES_IN_SECONDS = 30 * 24 * 60 * 60;

function secret(): string {
  const value = process.env.VISITOR_TOKEN_SECRET?.trim();
  if (!value || value.length < 32) throw new Error("VISITOR_TOKEN_SECRET must be at least 32 characters");
  return value;
}

export function assertVisitorTokenConfigured(): void {
  secret();
}

export function signVisitorToken(userId: string): string {
  return jwt.sign({}, secret(), { algorithm: "HS256", subject: userId, issuer: ISSUER, expiresIn: EXPIRES_IN_SECONDS });
}

/** Returns the visitor id, or null for a forged, expired or foreign token. */
export function verifyVisitorToken(token: string): string | null {
  const key = secret();
  try {
    const payload = jwt.verify(token, key, { algorithms: ["HS256"], issuer: ISSUER });
    return typeof payload === "object" && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}
