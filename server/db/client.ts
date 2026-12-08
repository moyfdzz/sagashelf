import { neon, neonConfig } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";

import * as schema from "./schema";

/** The port of the local HTTP proxy for Postgres that the Lighthouse job of CI runs (SAG-255). */
export const localProxyPort = 4444;

// The host as the driver reads it from the address: an IPv6 one keeps its brackets.
const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

const neonEndpoint = neonConfig.fetchEndpoint;

/**
 * Where the driver sends a query: Neon's own address, except for a database on this computer,
 * which is reached through the local proxy (SAG-255, ADR-083). Only the host of `DATABASE_URL`
 * decides, so no setting can send the queries of a deployment anywhere else: a Neon address is
 * never local, and a Worker of Cloudflare cannot reach a local one. The proxy serves the one
 * database it was started with, whatever the port of the address.
 */
export function sqlEndpoint(
  host: string,
  port: number | string,
  options?: { jwtAuth?: boolean },
): string {
  if (localHosts.has(host)) return `http://${host}:${localProxyPort}/sql`;
  return typeof neonEndpoint === "function"
    ? neonEndpoint(host, port, options)
    : neonEndpoint;
}

neonConfig.fetchEndpoint = sqlEndpoint;

/**
 * A database client for the Worker. Each query is one HTTPS request to Neon, so it counts
 * against the Worker's limit of 50 subrequests per invocation. A transaction is a list of
 * statements sent together (`db.batch([...])`), with no read in the middle, which is why
 * ids are made in the app or by `uuidv7()` before the batch.
 */
export function createDb(databaseUrl: string) {
  return drizzle({ client: neon(databaseUrl), schema });
}
