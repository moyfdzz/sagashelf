import type { ReactNode } from "react";

/** A section of the home with its heading, named by it for a screen reader. */
export function HomeSection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="container mx-auto px-4 py-16">
      <h2 id={id} className="text-3xl font-bold tracking-tight text-balance">
        {title}
      </h2>
      {children}
    </section>
  );
}
