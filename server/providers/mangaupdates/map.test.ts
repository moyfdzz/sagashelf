import { describe, expect, it } from "vitest";

import {
  berserkSeries,
  chainsawManSeries,
  levelingUpAloneSeries,
  soloLevelingSeries,
} from "../../testing/mangaupdates";
import { parseSeries, volumesOfStatus } from "./map";

describe("the volumes in the status of a series (SAG-327)", () => {
  it("reads the count of an ongoing series and ignores the note after it", () => {
    expect(parseSeries(berserkSeries)).toEqual({
      volumeCount: 43,
      final: false,
    });
  });

  it("takes the total of a series in parts, not the count of a part", () => {
    expect(parseSeries(chainsawManSeries)).toEqual({
      volumeCount: 24,
      final: true,
    });
  });

  it("finds the volumes on the line after the chapters", () => {
    expect(parseSeries(soloLevelingSeries)).toEqual({
      volumeCount: 15,
      final: true,
    });
  });

  it("gives no count for a series that counts only chapters", () => {
    expect(parseSeries(levelingUpAloneSeries)).toEqual({
      volumeCount: null,
      final: false,
    });
  });

  it("reads one volume, Windows line ends and a hiatus", () => {
    expect(volumesOfStatus("1 Volume (Complete)")).toEqual({
      volumeCount: 1,
      final: true,
    });
    expect(
      volumesOfStatus("15 Volumes (Hiatus)\r\n\r\nPart 1: 9 Volumes"),
    ).toEqual({ volumeCount: 15, final: false });
  });

  it("never reads a count from a part, a sentence or a number out of range", () => {
    for (const status of [
      "Ongoing\n\nPart 1: 11 Volumes (Complete)",
      "Ongoing\n\n11 Volumes (Complete)",
      "Licensed in 3 volumes by Viz",
      "0 Volumes (Ongoing)",
      "1001 Volumes (Ongoing)",
      "12345 Volumes",
      "",
    ]) {
      expect(volumesOfStatus(status), status).toEqual({
        volumeCount: null,
        final: false,
      });
    }
  });

  it("does not read 'Incomplete' as complete", () => {
    expect(volumesOfStatus("5 Volumes (Incomplete)")).toEqual({
      volumeCount: 5,
      final: false,
    });
  });

  it("refuses what is not a series", () => {
    for (const answer of [
      null,
      "Berserk",
      [],
      {},
      { series_id: "51239621230" },
    ]) {
      expect(parseSeries(answer)).toBeNull();
    }
    expect(parseSeries({ series_id: 1 })).toEqual({
      volumeCount: null,
      final: false,
    });
  });
});
