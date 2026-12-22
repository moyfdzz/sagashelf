import { http, HttpResponse } from "msw";

/**
 * MangaUpdates fixtures and handlers for the tests, shaped like the real answers of
 * `GET /v1/series/<id>` (read 2026-12-07), cut down to the fields the adapter reads and a few
 * around them. `mangaupdatesHandlers()` goes into `mswServer.use(...)`.
 */
const mangaupdatesBase = "https://api.mangaupdates.com/v1";

/** Berserk, the manga of the MangaDex fixtures: its `mu` link `njeqwry` is this id. */
export const berserkSeriesId = 51239621230;
export const chainsawManSeriesId = 75336092483;
const soloLevelingSeriesId = 15180124327;
const levelingUpAloneSeriesId = 2031887203;
export const missingSeriesId = 1;
export const limitedSeriesId = 429429;
export const brokenSeriesId = 500500;
export const failingSeriesId = 503503;
export const refusedSeriesId = 403403;

export const berserkSeries = {
  series_id: berserkSeriesId,
  title: "Berserk",
  type: "Manga",
  status:
    "43 Volumes (Ongoing)\n\n*[MORI Kouji](https://www.mangaupdates.com/authors.html?id=38824888050) took over the writing and [Studio Gaga](https://www.mangaupdates.com/authors.html?id=58953789514) the art starting with Vol 42, Episode 365. More details [here](https://www.hakusensha.co.jp/information/63802).*",
  completed: false,
};

/** Complete, with one line per part after a blank line. */
export const chainsawManSeries = {
  series_id: chainsawManSeriesId,
  title: "Chainsaw Man",
  type: "Manga",
  status:
    "24 Volumes (Complete)\n\nPart 1: 11 Volumes (Complete)  \nPart 2: 13 Volumes (Complete)\n\n",
  completed: true,
  latest_chapter: 232,
};

/** The chapters first, the volumes on the next line. */
export const soloLevelingSeries = {
  series_id: soloLevelingSeriesId,
  title: "Solo Leveling",
  type: "Manhwa",
  status:
    "200 Chapters + Prologue (Complete)  \n15 Volumes (Complete)  \n\nS1: Prologue + 110 Chapters (1-110)  \nS2: 69 Chapters (111-179)  \nEpilogue: 21 Chapters\n\n",
  completed: true,
};

/** A webtoon: chapters only. */
export const levelingUpAloneSeries = {
  series_id: levelingUpAloneSeriesId,
  title: "Leveling Up Alone",
  type: "Manhwa",
  status:
    "183 Chapters (Complete)\n\nS1: 110 Chapters (1\\~110)  \nS2: 50 Chapters (111\\~160)  \nS3: 23 Chapters (161~183)",
  completed: false,
};

const seriesById: Record<string, object> = {
  [berserkSeriesId]: berserkSeries,
  [chainsawManSeriesId]: chainsawManSeries,
  [soloLevelingSeriesId]: soloLevelingSeries,
  [levelingUpAloneSeriesId]: levelingUpAloneSeries,
};

export type SeenSeries = { id: string; headers: Headers };

export function mangaupdatesHandlers(seen: SeenSeries[] = []) {
  return [
    http.get(`${mangaupdatesBase}/series/:id`, ({ request, params }) => {
      const id = String(params.id);
      seen.push({ id, headers: request.headers });
      const series = seriesById[id];
      if (series) return HttpResponse.json(series);
      if (id === String(limitedSeriesId)) {
        return new HttpResponse(null, { status: 429 });
      }
      if (id === String(failingSeriesId)) {
        return new HttpResponse(null, { status: 503 });
      }
      if (id === String(refusedSeriesId)) {
        // A made-up block page: what the real 403 says is what SAG-349 is asking.
        return new HttpResponse(
          `<!DOCTYPE html>\n<html><title>Blocked</title>${"<p>no</p>".repeat(2000)}</html>`,
          {
            status: 403,
            headers: {
              "Content-Type": "text/html; charset=UTF-8",
              Server: "demo-edge",
              "cf-mitigated": "challenge",
              "cf-ray": "demo-ray",
            },
          },
        );
      }
      if (id === String(brokenSeriesId)) {
        return HttpResponse.json({ reason: "not a series" });
      }
      // The real 404 has an empty body.
      return new HttpResponse(null, { status: 404 });
    }),
  ];
}
