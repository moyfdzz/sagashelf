import { describe, expect, it } from "vitest";

import {
  databaseTarget,
  isLocalTarget,
  localDatabaseUrl,
} from "./database-target";

const remote =
  "postgresql://owner:s3cretpass@ep-quiet-1.us-east-2.aws.neon.test/neondb?sslmode=require";

function refusal(url: string): string {
  try {
    databaseTarget(url);
  } catch (error) {
    return String(error);
  }
  return "";
}

describe("databaseTarget", () => {
  it.each([
    localDatabaseUrl,
    "postgres://sagashelf@localhost:5432/sagashelf",
    "postgres://sagashelf@[::1]:5432/sagashelf_test",
    "postgresql://sagashelf:pw@127.0.0.1/sagashelf",
  ])("reads %s as local", (url) => {
    expect(isLocalTarget(databaseTarget(url))).toBe(true);
  });

  it("reads the host and the database of a remote address", () => {
    const target = databaseTarget(remote);

    expect(target).toEqual({
      host: "ep-quiet-1.us-east-2.aws.neon.test",
      database: "neondb",
    });
    expect(isLocalTarget(target)).toBe(false);
  });

  it("takes the host of ?host=, which wins over the one written before it", () => {
    const target = databaseTarget(
      "postgres://u:p@127.0.0.1/sagashelf_test?host=db.example.test",
    );

    expect(target.host).toBe("db.example.test");
    expect(isLocalTarget(target)).toBe(false);
  });

  it.each([
    "postgres://u@127.0.0.1.example.test/sagashelf",
    "postgres://u@localhost.example.test/sagashelf",
    "postgres://u@0.0.0.0/sagashelf",
  ])("does not read %s as local", (url) => {
    expect(isLocalTarget(databaseTarget(url))).toBe(false);
  });

  it.each([
    ["nothing", ""],
    ["a word", "production"],
    ["another protocol", "https://owner:s3cretpass@db.test/neondb"],
    ["Neon's psql line", `psql '${remote}'`],
    ["quotes around it", `"${remote}"`],
    ["a / in the password", "postgres://owner:12/s3cretpass@db.test/neondb"],
    ["a # in the password", "postgres://owner:12#s3cretpass@db.test/neondb"],
    [
      "a / and a ? in the password",
      "postgres://owner:1/s3cretpass?@db.test/neondb",
    ],
    [
      "the address pasted twice",
      "postgres://owner:s3cretpass@db.test/neondbpostgres://owner:s3cretpass@db.test/neondb",
    ],
    [
      "an @ and a # in the password",
      "postgres://owner:abc@s3cretpass#x@db.test/neondb",
    ],
    [
      "an @, a / and a ? in the password",
      "postgres://owner:abc@host/s3cretpass?x@db.test/neondb",
    ],
    [
      "more than a host in ?host=",
      "postgres://u@db.test/neondb?host=db.test%2Fs3cretpass",
    ],
    [
      "more than a name as the database",
      "postgres://u@db.test/neondb/s3cretpass",
    ],
    ["no database", "postgres://s3cretpass:pw@db.test"],
    ["only a / as the database", "postgres://s3cretpass:pw@db.test/"],
  ])("refuses %s without repeating it", (_name, url) => {
    const message = refusal(url);

    expect(message).toContain("DATABASE_URL is not a valid connection string");
    expect(message).not.toContain("s3cretpass");
  });
});
