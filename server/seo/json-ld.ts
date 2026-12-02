import { absoluteUrl } from "../host";

// The structured data of the pages that are not one work (SAG-236); a title has its own in
// `server/media/json-ld.ts`. Only what the page itself shows, with addresses on the apex domain.

/** The site itself, on the home: its name and its one address. */
export function websiteJsonLd(name: string): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name,
    url: absoluteUrl("/"),
  };
}

export type SagaJsonLdInput = {
  name: string;
  description: string;
  /** Absolute addresses. */
  url: string;
  image: string | null;
};

/** A saga is a series of works told in several formats. */
export function sagaJsonLd(input: SagaJsonLdInput): Record<string, unknown> {
  return {
    "@context": "https://schema.org",
    "@type": "CreativeWorkSeries",
    name: input.name,
    url: input.url,
    description: input.description,
    ...(input.image ? { image: input.image } : {}),
  };
}
