import { ClerkProvider } from "@clerk/react-router";

type Props = {
  clerkState: unknown;
  publishableKey: string;
};

/**
 * Clerk's provider with nothing inside: mounting it loads Clerk's script, which renews the session
 * token. Loaded on its own by `ClerkSession` after the page is interactive (SAG-315).
 */
export function ClerkRenewal({ clerkState, publishableKey }: Props) {
  return (
    <ClerkProvider
      loaderData={clerkState}
      publishableKey={publishableKey}
      signInUrl="/sign-in"
      signUpUrl="/sign-up"
    >
      {null}
    </ClerkProvider>
  );
}
