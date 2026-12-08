import { describe, expect, it } from "vitest";

import { localProxyPort, sqlEndpoint } from "./client";

describe("sqlEndpoint (SAG-255)", () => {
  it("sends the queries of a Neon database to Neon over HTTPS, as the driver does", () => {
    expect(
      sqlEndpoint("ep-quiet-sky-123456.us-east-2.aws.neon.tech", 5432),
    ).toBe("https://api.us-east-2.aws.neon.tech/sql");
  });

  it("sends those of a database on this computer to the local proxy", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(sqlEndpoint(host, 5432)).toBe(
        `http://${host}:${localProxyPort}/sql`,
      );
    }
  });

  it("never takes a host that only looks local for one", () => {
    for (const host of [
      "localhost.example.com",
      "127.0.0.1.nip.io",
      "db.localhost",
      "LOCALHOST.neon.tech",
    ]) {
      expect(sqlEndpoint(host, 5432)).toMatch(/^https:\/\//);
    }
  });
});
