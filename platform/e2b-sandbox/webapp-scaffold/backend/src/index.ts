import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { existsSync } from "node:fs";
import { registerRoutes } from "./routes.js";

const app = new Hono();
const isProduction = process.env.NODE_ENV === "production";
const port = Number(process.env.PORT || (isProduction ? 3000 : process.env.ATOMS_API_PORT || 3002));
const hostname = "0.0.0.0";
const frontendDist = "./frontend/dist";

registerRoutes(app);

if (isProduction && existsSync(frontendDist)) {
  app.use("/*", serveStatic({ root: frontendDist }));
  app.get("*", async (c, next) => {
    if (c.req.path.startsWith("/api")) return next();
    return serveStatic({ path: `${frontendDist}/index.html` })(c, next);
  });
}

serve({ fetch: app.fetch, port, hostname }, () => {
  console.log(`[atoms backend] listening on ${hostname}:${port}`);
});
