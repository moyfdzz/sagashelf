/**
 * The pages a visitor can open that the end-to-end run can draw: none reads the database, which CI
 * does not have. A public page has one address per language (English bare, Spanish under `/es`,
 * ADR-075), so both are here; the other pages take the language of the browser. The trending, saga
 * and title pages read the database: their render tests are measured at 320 px by `npm run test:a11y`.
 */
export const publicPages = [
  { name: "home", path: "/" },
  { name: "home in Spanish", path: "/es" },
  { name: "privacy", path: "/privacy" },
  { name: "privacy in Spanish", path: "/es/privacy" },
  { name: "terms", path: "/terms" },
  { name: "terms in Spanish", path: "/es/terms" },
  { name: "community", path: "/community" },
  { name: "community in Spanish", path: "/es/community" },
  { name: "credits", path: "/credits" },
  { name: "credits in Spanish", path: "/es/credits" },
  { name: "search", path: "/search" },
  { name: "account restricted", path: "/account-restricted" },
  { name: "contact", path: "/contact" },
  { name: "contact, message sent", path: "/contact?sent=1" },
  { name: "404", path: "/does-not-exist" },
] as const;
