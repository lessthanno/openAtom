import { defineConfig } from "prisma/config";
import { loadBootstrapEnv } from "../lib/bootstrap-env";

loadBootstrapEnv();

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  // `prisma generate` needs no database, so builds may run without DATABASE_URL.
  datasource: { url: process.env.DATABASE_URL ?? "mysql://unset:unset@localhost:3306/unset" },
});
