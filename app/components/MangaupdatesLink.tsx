import type { ReactNode } from "react";

import { textLinkClass } from "~/lib/ui";

/** The link back to MangaUpdates that its terms ask for (ADR-080); `Trans` puts the words inside it. */
export function MangaupdatesLink({ children }: { children?: ReactNode }) {
  return (
    <a
      href="https://www.mangaupdates.com/"
      rel="noreferrer"
      className={textLinkClass}
    >
      {children}
    </a>
  );
}
