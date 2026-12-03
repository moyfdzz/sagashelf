import { describe, expect, it } from "vitest";

import { cleanLine, countCharacters } from "../http/form-text";
import { maxSagaName } from "./admin-schema";
import { curatedSagas } from "./curated";

describe("the curated sagas", () => {
  it("has at least 20 sagas, as the ticket asks for the launch", () => {
    expect(curatedSagas.length).toBeGreaterThanOrEqual(20);
  });

  it("gives each saga a slug for its address, a name in both languages and works", () => {
    for (const saga of curatedSagas) {
      expect(saga.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(saga.titles.es.trim()).not.toBe("");
      expect(saga.titles.en.trim()).not.toBe("");
      expect(saga.members.length).toBeGreaterThanOrEqual(2);
    }
  });

  it("keeps each name within what the database and the curation screen take (SAG-200)", () => {
    // One name over it would make the sync fail on every run: it saves the changed sagas in one go.
    for (const saga of curatedSagas) {
      for (const name of [saga.titles.es, saga.titles.en]) {
        expect(cleanLine(name)).toBe(name);
        expect(countCharacters(name)).toBeLessThanOrEqual(maxSagaName);
      }
    }
  });

  it("uses each slug once", () => {
    const slugs = curatedSagas.map((saga) => saga.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it("lists only Wikidata item ids, and no work twice in a saga", () => {
    for (const saga of curatedSagas) {
      for (const qid of saga.members) expect(qid).toMatch(/^Q[0-9]{1,12}$/);
      expect(new Set(saga.members).size).toBe(saga.members.length);
    }
  });
});
