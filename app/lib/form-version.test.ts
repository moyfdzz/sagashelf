import { describe, expect, it } from "vitest";

import { formVersion } from "./form-version";

const loaded = "v1";

describe("formVersion", () => {
  it("is the version the page was loaded with, while nothing was refused", () => {
    expect(
      formVersion(null, { loaded, stale: undefined, saved: false }),
    ).toEqual({ version: "v1", kept: null });
  });

  it("is the version of now after a refusal for an old one, and keeps it", () => {
    expect(formVersion(null, { loaded, stale: "v2", saved: false })).toEqual({
      version: "v2",
      kept: { loaded: "v1", version: "v2" },
    });
  });

  it("stays the version of the refusal when the next answer is of another kind", () => {
    // A date out of order after the refusal: the page did not load its data again.
    const kept = { loaded: "v1", version: "v2" };

    expect(
      formVersion(kept, { loaded, stale: undefined, saved: false }),
    ).toEqual({ version: "v2", kept });
  });

  it("takes the version of a second refusal", () => {
    const kept = { loaded: "v1", version: "v2" };

    expect(formVersion(kept, { loaded, stale: "v3", saved: false })).toEqual({
      version: "v3",
      kept: { loaded: "v1", version: "v3" },
    });
  });

  it("goes back to the loader once the data was loaded again", () => {
    const kept = { loaded: "v1", version: "v2" };

    expect(
      formVersion(kept, { loaded: "v4", stale: undefined, saved: false }),
    ).toEqual({ version: "v4", kept: null });
  });

  it("goes back to the loader after a save, even one that left the version it was loaded with", () => {
    // A profile saved back to what it held when the page was opened has that version again.
    const kept = { loaded: "v1", version: "v2" };

    expect(
      formVersion(kept, { loaded, stale: undefined, saved: true }),
    ).toEqual({ version: "v1", kept: null });
  });
});
