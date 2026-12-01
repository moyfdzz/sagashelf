import { createInstance } from "i18next";
import { describe, expect, it } from "vitest";

import en from "./en.json";
import es from "./es.json";
import { loadTranslation, switchLanguage } from "./load";

async function spanishOnly() {
  const i18n = createInstance();
  await i18n.init({
    lng: "es",
    resources: { es: { translation: await loadTranslation("es") } },
    interpolation: { escapeValue: false },
  });
  return i18n;
}

describe("loadTranslation", () => {
  it("gives the text of the language asked for", async () => {
    expect(await loadTranslation("es")).toEqual(es);
    expect(await loadTranslation("en")).toEqual(en);
  });
});

describe("switchLanguage", () => {
  it("loads a language that is not there yet before switching to it", async () => {
    const i18n = await spanishOnly();
    expect(i18n.hasResourceBundle("en", "translation")).toBe(false);

    await switchLanguage(i18n, "en");

    expect(i18n.language).toBe("en");
    expect(i18n.t("errors.notFound.title")).toBe("Page not found");
  });

  it("does not switch when another language was asked for while the text was on its way", async () => {
    const i18n = await spanishOnly();

    await switchLanguage(i18n, "en", () => false);

    expect(i18n.language).toBe("es");
    // The text stays, so a later switch to it needs no fetch.
    expect(i18n.hasResourceBundle("en", "translation")).toBe(true);
  });

  it("switches back to a language it already has", async () => {
    const i18n = await spanishOnly();

    await switchLanguage(i18n, "en");
    await switchLanguage(i18n, "es");

    expect(i18n.language).toBe("es");
    expect(i18n.t("errors.notFound.title")).toBe("Página no encontrada");
  });
});
