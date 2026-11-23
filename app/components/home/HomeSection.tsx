import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/** A section of the home with its heading, named by it for a screen reader. */
export function HomeSection({
  id,
  title,
  intro,
  children,
}: {
  id: string;
  title: string;
  intro?: string;
  children?: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="container mx-auto px-4 py-16">
      <h2 id={id} className="text-3xl font-bold tracking-tight text-balance">
        {title}
      </h2>
      {intro ? (
        <p className="text-fg-muted mt-3 max-w-2xl text-lg">{intro}</p>
      ) : null}
      {children}
    </section>
  );
}

export type Feature = { icon: LucideIcon; title: string; body: string };

/**
 * A grid of cards, one per feature, each uncovered as it scrolls into view (`home-reveal` in
 * app/app.css). `ordered` makes it a list of steps. `columns` is a whole class name.
 */
export function FeatureList({
  features,
  ordered = false,
  columns,
}: {
  features: Feature[];
  ordered?: boolean;
  columns: string;
}) {
  const List = ordered ? "ol" : "ul";

  return (
    <List className={`mt-8 grid grid-cols-1 gap-4 ${columns}`}>
      {features.map(({ icon: Icon, title, body }) => (
        <li
          key={title}
          className="home-reveal bg-surface-raised border-border rounded-xl border p-5"
        >
          <span
            aria-hidden="true"
            className="bg-accent text-accent-fg inline-flex size-10 items-center justify-center rounded-full"
          >
            <Icon className="size-5" />
          </span>
          <h3 className="mt-3 text-lg font-semibold">{title}</h3>
          <p className="text-fg-muted mt-1">{body}</p>
        </li>
      ))}
    </List>
  );
}
