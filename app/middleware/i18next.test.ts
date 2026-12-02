import { RouterContextProvider } from "react-router";
import { describe, expect, it } from "vitest";

import {
  chosenLocale,
  getLocale,
  i18nextMiddleware,
  localeCookie,
} from "./i18next";

// The cookie as the switch writes it, and as the browser sends it back.
const cookieOf = async (value: string) =>
  (await localeCookie.serialize(value)).split(";")[0] ?? "";

// The language a request is read in: the real middleware, the real cookie and the real header.
async function localeFor(
  path: string,
  headers: Record<string, string> = {},
): Promise<string> {
  const context = new RouterContextProvider();
  const request = new Request(`https://sagashelf.app${path}`, { headers });
  await i18nextMiddleware({ request, context, params: {} } as never, () =>
    Promise.resolve(new Response()),
  );
  return getLocale(context);
}

describe("the language of a request (SAG-311)", () => {
  it("takes the language of the address on a public page, whatever the cookie or the browser say", async () => {
    expect(await localeFor("/trending", { Cookie: await cookieOf("es") })).toBe(
      "en",
    );
    expect(await localeFor("/", { "Accept-Language": "es-MX,es;q=0.9" })).toBe(
      "en",
    );
    expect(
      await localeFor("/es/trending", { Cookie: await cookieOf("en") }),
    ).toBe("es");
    expect(
      await localeFor("/es/sagas/star-wars.data", {
        "Accept-Language": "en-US",
      }),
    ).toBe("es");
  });

  it("gives a search engine, which sends no language, the language of the address", async () => {
    expect(await localeFor("/privacy")).toBe("en");
    expect(await localeFor("/es/privacy")).toBe("es");
  });

  it("leaves every other page to the cookie, then the browser, then Spanish", async () => {
    expect(await localeFor("/library", { Cookie: await cookieOf("en") })).toBe(
      "en",
    );
    expect(
      await localeFor("/search", {
        Cookie: await cookieOf("es"),
        "Accept-Language": "en-US",
      }),
    ).toBe("es");
    expect(await localeFor("/search", { "Accept-Language": "en-US" })).toBe(
      "en",
    );
    expect(await localeFor("/search")).toBe("es");
  });
});

describe("chosenLocale", () => {
  it("reads the language of the switch from the cookie, and nothing else", async () => {
    const cookie = async (value: string) =>
      new Request("https://sagashelf.app/", {
        headers: { Cookie: await cookieOf(value) },
      });

    expect(await chosenLocale(await cookie("en"))).toBe("en");
    expect(await chosenLocale(await cookie("es"))).toBe("es");
    expect(await chosenLocale(await cookie("fr"))).toBeNull();
    expect(
      await chosenLocale(
        new Request("https://sagashelf.app/", {
          headers: { Cookie: "other=es; locale=es" },
        }),
      ),
    ).toBeNull();
    expect(
      await chosenLocale(new Request("https://sagashelf.app/")),
    ).toBeNull();
  });
});
