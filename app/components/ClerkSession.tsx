import {
  lazy,
  Suspense,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react";

type Props = {
  clerkState: unknown;
  publishableKey: string;
  children: ReactNode;
};

type RenewalProps = Omit<Props, "children">;

const noop = () => () => {};

const importRenewal = () => import("./ClerkRenewal");

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Clerk's provider (about 32 KB gzipped) is a chunk of its own. A failed load is tried again after
 * each pause, since `lazy` keeps its first answer for the whole tab. When every try fails, nothing
 * is drawn instead of the error page: the page only loses the renewal, and the console gets the
 * name of the error, never its message.
 */
export async function loadRenewal(
  load: () => Promise<typeof import("./ClerkRenewal")>,
  pauses: readonly number[] = [1_000, 5_000, 15_000],
  wait: (ms: number) => Promise<void> = sleep,
): Promise<{ default: ComponentType<RenewalProps> }> {
  for (let tried = 0; ; tried += 1) {
    try {
      return { default: (await load()).ClerkRenewal };
    } catch (error) {
      const pause = pauses[tried];
      if (pause === undefined) {
        console.warn(
          "Clerk's provider did not load, so this page does not renew the session:",
          error instanceof Error ? error.name : "unknown",
        );
        return { default: () => null };
      }
      await wait(pause);
    }
  }
}

const ClerkRenewal = lazy(() => loadRenewal(importRenewal));

// The browser starts the download when it runs this file, while the page hydrates, so the
// renewal starts as soon as it can. A failure here is tried again by `lazy` after hydration.
if (typeof document !== "undefined") {
  importRenewal().catch(noop);
}

/**
 * Loads Clerk's script on a page of a signed-in person, and draws nothing of its own. Clerk's
 * session token lasts 60 seconds and only this script renews it, so without it a form that stays
 * open for a minute would be sent with an expired session and the person would be sent to sign
 * in. The page keeps working if the script cannot load: it only loses the renewal.
 *
 * No component of these pages reads Clerk, so the provider sits next to the page instead of
 * around it, and is mounted once the page is interactive (SAG-315): its code is fetched while the
 * page hydrates instead of before it, and mounting it never mounts the page again. A page that calls a Clerk hook (sign-out)
 * wraps itself in `ClerkProvider` instead.
 */
export function ClerkSession({ clerkState, publishableKey, children }: Props) {
  // False on the server and while hydrating, true after.
  const hydrated = useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
  return (
    <>
      {children}
      {hydrated && (
        <Suspense fallback={null}>
          <ClerkRenewal
            clerkState={clerkState}
            publishableKey={publishableKey}
          />
        </Suspense>
      )}
    </>
  );
}
