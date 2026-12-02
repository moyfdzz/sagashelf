import { SignIn } from "@clerk/react-router";
import { rootAuthLoader } from "@clerk/react-router/server";
import { data } from "react-router";

import type { Route } from "./+types/sign-in";
import { noindexFollowMeta } from "~/lib/meta";
import { ClerkAuthPage } from "~/components/ClerkAuthPage";
import { getInstance } from "~/middleware/i18next";
import { safeRedirectPath } from "~server/http/redirect-path";
import { getClerkKeys } from "~server/runtime-env";

export async function loader(args: Route.LoaderArgs) {
  const keys = getClerkKeys();
  if (!keys) throw data({ error: "auth_not_configured" }, { status: 503 });

  const { t } = getInstance(args.context);
  const redirectTo = safeRedirectPath(
    new URL(args.request.url).searchParams.get("redirectTo"),
  );
  return rootAuthLoader(args, () => ({
    title: t("auth.signIn.title"),
    publishableKey: keys.publishableKey,
    redirectTo,
  }));
}

export function meta({ loaderData }: Route.MetaArgs) {
  return [{ title: loaderData?.title }, noindexFollowMeta];
}

export default function SignInPage({ loaderData }: Route.ComponentProps) {
  return (
    <ClerkAuthPage
      clerkState={loaderData}
      publishableKey={loaderData.publishableKey}
    >
      <SignIn
        path="/sign-in"
        signUpUrl="/sign-up"
        fallbackRedirectUrl={loaderData.redirectTo}
      />
    </ClerkAuthPage>
  );
}
