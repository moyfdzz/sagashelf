/**
 * Whether a part of an address can be the slug of a saga: lowercase words joined by hyphens, at
 * most 80 characters. Anything else answers 404 before the database is asked.
 */
export const isSagaSlug = (slug: string): boolean =>
  slug.length <= 80 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug);
