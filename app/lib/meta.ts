import type { MetaDescriptor } from "react-router";

/**
 * Asks search engines to leave a page out and not to follow its links: every page of a session,
 * the administration, a form, a page that answered an error (SAG-236). Written once here; a test
 * fails on a route that writes its own.
 */
export const noindexMeta = {
  name: "robots",
  content: "noindex, nofollow",
} as const satisfies MetaDescriptor;

/** Leaves the page out but lets search engines follow its links (the search, the sign-in pages). */
export const noindexFollowMeta = {
  name: "robots",
  content: "noindex, follow",
} as const satisfies MetaDescriptor;

/** The absolute address of a public page in each language (`pageAddresses` of the server). */
export type LanguageUrls = { en: string; es: string };

/**
 * The other languages of a public page (SAG-311, ADR-075): one `alternate` per language and
 * `x-default` on the English address, the one a person whose language the site lacks reads. Every
 * version lists all of them, itself included, as Google asks.
 */
export function languageAlternates(urls: LanguageUrls): MetaDescriptor[] {
  return [
    { tagName: "link", rel: "alternate", hrefLang: "es", href: urls.es },
    { tagName: "link", rel: "alternate", hrefLang: "en", href: urls.en },
    { tagName: "link", rel: "alternate", hrefLang: "x-default", href: urls.en },
  ];
}

/** What a public page tells search engines and the sites where its link is shared. */
export type ShareCard = {
  /** The text of `<title>`, with the name of the site. */
  pageTitle: string;
  /** The name of the page alone, for the card of a shared link. */
  title: string;
  description: string | null;
  /** Absolute, on the apex domain (`absoluteUrl` of `server/host.ts`, ADR-074). */
  canonicalUrl: string;
  /** The page in each language, for `hreflang`. */
  languageUrls: LanguageUrls;
  /** Absolute; without one the card is the small one. */
  imageUrl?: string | null;
  /** Open Graph type: `website` unless the page is one work. */
  ogType?: string;
};

/**
 * The title, the description, the canonical address, the other languages and the Open Graph and Twitter tags of a
 * public page (SAG-236). A large card only when there is a picture.
 */
export function shareMeta(card: ShareCard): MetaDescriptor[] {
  const description = card.description
    ? [
        { name: "description", content: card.description },
        { property: "og:description", content: card.description },
      ]
    : [];
  return [
    { title: card.pageTitle },
    ...description,
    { tagName: "link", rel: "canonical", href: card.canonicalUrl },
    ...languageAlternates(card.languageUrls),
    { property: "og:type", content: card.ogType ?? "website" },
    { property: "og:title", content: card.title },
    { property: "og:url", content: card.canonicalUrl },
    ...(card.imageUrl
      ? [
          { property: "og:image", content: card.imageUrl },
          { name: "twitter:card", content: "summary_large_image" },
        ]
      : [{ name: "twitter:card", content: "summary" }]),
  ];
}
