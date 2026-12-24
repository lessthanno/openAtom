import type { Hono } from "hono";
import { getDb } from "./db.js";

export function registerRoutes(app: Hono): void {
  app.get("/api/health", async (c) => {
    await getDb();
    return c.json({ ok: true });
  });
}
