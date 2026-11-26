import { defineConfig } from "drizzle-kit";

import { localDatabaseUrl } from "./server/migrations/database-target";

export default defineConfig({
  dialect: "postgresql",
  schema: "./server/db/schema/index.ts",
  out: "./drizzle",
  dbCredentials: {
    // Without DATABASE_URL the commands run against the local Docker database
    // (`npm run db:up`), never against a remote one by accident. For Neon, set
    // DATABASE_URL in your own terminal for that one command and never write it in a file.
    // `npm run db:migrate` asks before it changes a database that is not local (SAG-204).
    url: process.env.DATABASE_URL ?? localDatabaseUrl,
  },
});
