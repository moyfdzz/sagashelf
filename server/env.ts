import { z } from "zod";

const envSchema = z.object({
  APP_ENV: z.enum(["development", "preview", "staging", "production"]),
  // The Neon connection string, a Workers secret (pooled, for the HTTP driver). Optional so
  // previews and tests start without it; `getDb()` fails with a clear message if it is needed.
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\//)
    .optional(),
  // Clerk (SAG-10). Optional so previews and tests start without them; the auth guards
  // fail with a clear message if they are needed. The publishable and JWT public keys are
  // public values; the secret key is a Workers secret.
  CLERK_PUBLISHABLE_KEY: z
    .string()
    .regex(/^pk_(test|live)_/)
    .optional(),
  CLERK_SECRET_KEY: z
    .string()
    .regex(/^sk_(test|live)_/)
    .optional(),
  // The instance's PEM public key: lets the Worker verify sessions without a network call.
  CLERK_JWT_KEY: z.string().min(1).optional(),
  // The Svix signing secret of the Clerk webhook endpoint (SAG-11), a Workers secret.
  CLERK_WEBHOOK_SIGNING_SECRET: z
    .string()
    .regex(/^whsec_/)
    .optional(),
  // The TMDB "API Read Access Token" (SAG-13), a Workers secret. Optional so previews and tests
  // start without it; with none, no provider is used and the search answers from the database.
  TMDB_READ_ACCESS_TOKEN: z.string().min(1).optional(),
  // The Google Books API key (SAG-67), a Workers secret. With none, the book search has no fallback
  // when Open Library cannot answer. Unset in CI and in previews, so no test reaches Google.
  GOOGLE_BOOKS_API_KEY: z.string().min(1).optional(),
  // Switches Open Library on (SAG-14). It needs no key, so this is a plain variable, not a secret.
  // Left unset in CI and in previews, so no test reaches the real service.
  OPEN_LIBRARY_ENABLED: z.enum(["true", "false"]).optional(),
  // The same for MangaDex (SAG-66): no key, a plain variable, unset in CI and in previews.
  MANGADEX_ENABLED: z.enum(["true", "false"]).optional(),
  // The same for Wikidata (SAG-16): no key, a plain variable, unset in CI and in previews.
  WIKIDATA_ENABLED: z.enum(["true", "false"]).optional(),
  // The same for TVmaze (SAG-90): no key, a plain variable, unset in CI and in previews.
  TVMAZE_ENABLED: z.enum(["true", "false"]).optional(),
  // The same for MangaUpdates (SAG-327): no key, a plain variable, unset in CI and in previews.
  MANGAUPDATES_ENABLED: z.enum(["true", "false"]).optional(),
  // Switches the webhooks to Discord on (SAG-27): the settings page that saves an address, the test
  // button and the delivery job. It needs no key (the address is the person's, kept in their row), so
  // it is a plain variable, unset in CI and in previews, where nothing is ever sent.
  WEBHOOKS_ENABLED: z.enum(["true", "false"]).optional(),
  // Switches the tracker of the cookieless analytics on (SAG-24, ADR-050). Off, no page loads it and
  // nothing is measured. It is turned on only once the privacy policy describes what is measured.
  // A plain variable, unset in CI and in previews.
  ANALYTICS_ENABLED: z.enum(["true", "false"]).optional(),
  // The address Sentry gives to send errors to (SAG-260, ADR-087), a Workers secret. Its form is
  // checked where it is used (`server/errors/sentry.ts`): a wrong one leaves Sentry off and the site
  // up. Unset in CI, in previews and in local development, where nothing is ever sent.
  SENTRY_DSN: z.string().optional(),
  // The moderation service that checks a profile picture before it is saved (SAG-109, ADR-037). The
  // user is an id and the secret a Workers secret. With either one missing nobody can upload a
  // picture, which is the case in CI and in previews, where nothing is ever sent.
  SIGHTENGINE_API_USER: z.string().min(1).optional(),
  SIGHTENGINE_API_SECRET: z.string().min(1).optional(),
  // The origin of the custom domain of the R2 bucket of profile pictures (SAG-329, ADR-084), a plain
  // variable in wrangler.jsonc. With it or the `PICTURES` binding missing nobody can upload a picture,
  // which is the case in CI, in previews and in local development.
  PICTURES_ORIGIN: z
    .string()
    .regex(/^https:\/\/[a-z0-9.-]+$/)
    .optional(),
});

export type AppEnv = z.infer<typeof envSchema>;

/**
 * Validates raw Worker bindings. Errors name the variables that failed and
 * never include their values, so a bad secret cannot leak into logs.
 */
export function parseEnv(raw: Record<string, unknown>): AppEnv {
  const result = envSchema.safeParse(raw);
  if (result.success) return result.data;

  const names = [
    ...new Set(result.error.issues.map((issue) => issue.path.join("."))),
  ];
  throw new Error(
    `Invalid or missing environment variables: ${names.join(", ")}`,
  );
}
