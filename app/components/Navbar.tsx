import {
  Bell,
  House,
  Layers,
  Library,
  LogIn,
  Search,
  Sparkles,
  TrendingUp,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";
import { useLocalizedPath } from "~/lib/use-localized-path";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, NavLink, useLocation } from "react-router";

import { AccountItemLabel, AccountLinks } from "~/components/AccountLinks";
import { CountBubble } from "~/components/CountBubble";
import { NotificationBell } from "~/components/NotificationBell";
import { AccountMenu } from "~/components/AccountMenu";
import { LanguageSwitcher } from "~/components/LanguageSwitcher";
import { LogoMark } from "~/components/LogoMark";
import { ThemeSwitch } from "~/components/ThemeSwitch";
import { cappedCount } from "~/lib/badge";
import { panelOffset } from "~/lib/panel-offset";
import type { Theme } from "~/lib/theme";

const focusClass =
  "focus-visible:outline-accent focus-visible:outline-2 focus-visible:-outline-offset-2";

const linkClass = (active: boolean) =>
  `flex items-center gap-2 rounded-md px-3 py-2 text-lg font-semibold transition-colors max-xl:flex-wrap max-xl:hyphens-auto max-xl:[overflow-wrap:anywhere] xl:px-2 xl:text-base 2xl:gap-1.5 2xl:text-lg ${focusClass} ${
    active ? "text-accent" : "text-fg-muted hover:text-accent"
  }`;

const authLinkClass = `text-fg-muted hover:text-accent rounded-md px-3 py-2 font-semibold transition-colors ${focusClass}`;

const signUpClass = `bg-accent text-accent-fg rounded-md px-3 py-2 font-semibold transition hover:brightness-95 ${focusClass}`;

const accountItemClass = `text-fg hover:bg-fg/10 block rounded-md px-3 py-2 font-semibold hyphens-auto [overflow-wrap:anywhere] ${focusClass}`;

/**
 * The icon in front of a link of the row (SAG-157): drawn in the panel of a phone and from 1536 px,
 * where the row has room; from 1280 to 1535 px the links are words only. Hidden from a screen
 * reader, because the word names the link.
 */
function NavIcon({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <Icon
      aria-hidden="true"
      className="size-5 shrink-0 @max-[12rem]:hidden xl:hidden 2xl:block 2xl:size-4"
    />
  );
}

/** One link of the header. Only what differs from a plain page link of the router is written. */
type NavItem = {
  icon: LucideIcon;
  label: string;
  to: string;
  /** A session page: a plain anchor (ADR-018), whose highlight is read from the route. */
  session?: boolean;
  /** A count drawn as a pill after the word; zero or none draws nothing. */
  badge?: number;
  /** On the wide row it is a bell next to the account (SAG-263): the link is only in the panel. */
  phoneOnly?: boolean;
};

/**
 * Puts the open panel under the button, its right edge on the button's as always, then slides it so
 * it stays inside the gutter of the page (SAG-280): with large text the button can sit at the left or
 * in the middle of a row, and a panel tied to its right edge ran off the page. On a phone with normal
 * text the button is at the end of the row, so nothing slides. The position is set on the element, not
 * in the markup, which the strict policy of the page forbids (as in `NotesPreview`).
 */
function placePanel(element: HTMLElement, anchor: HTMLElement) {
  const box = anchor.getBoundingClientRect();
  const width = element.offsetWidth;
  const wanted = box.right - width;
  const slide = panelOffset({
    iconLeft: wanted,
    panelWidth: width,
    viewportWidth: document.documentElement.clientWidth,
    // The gutter of the header (`px-4`), which grows with the text.
    margin: parseFloat(getComputedStyle(document.documentElement).fontSize),
  });
  element.style.setProperty("left", `${wanted + slide - box.left}px`);
}

/**
 * The name of the app, which may break where a capital starts ("Saga" and "Shelf") when, and only
 * when, it has no room: on a 320 px page with the text at 220% (SAG-280). `<wbr>` adds no text, so the
 * name of the link stays whole.
 */
function AppName({ name }: { name: string }) {
  // No lookbehind: Safari reads one only from 16.4.
  const lowerThenUpper = name.search(/\p{Ll}\p{Lu}/u);
  const cut = lowerThenUpper < 0 ? -1 : lowerThenUpper + 1;
  if (cut <= 0) return <span>{name}</span>;
  return (
    <span>
      {name.slice(0, cut)}
      <wbr />
      {name.slice(cut)}
    </span>
  );
}

/**
 * The header. From 1280 px up it is one row: the logo, the navigation links, the language and theme
 * switches and the account (a menu for a signed-in person, sign-in and sign-up for a visitor). On a
 * phone (SAG-96, SAG-104) it is one row too: the logo and the name on the left, and on the right the
 * language (`ES` and `EN`), the theme switch and the "Menu" button, whose word shows from 420 px; below
 * 360 px the switches go to a second row. The links, and the account ones under a divider, are in a
 * panel that button shows, which opens right under it. The links are written once: the panel is a
 * wrapper that wide screens draw as if it were not there (`xl:contents`), which is why the order of
 * the wide row is spelled out (`xl:order-*`).
 *
 * The widths behind those breakpoints, and the room left in the wide row, were measured: see
 * `docs/header.md`. A new link, a larger icon or a wider word needs those measures again.
 *
 * On the wide row the notifications are a bell next to the account (`NotificationBell`, SAG-263); on a
 * phone they are a link of the panel with a pill, so the "Menu" button carries the count too (a bubble
 * over its corner, which adds no width, SAG-106) and its name says how many are pending.
 *
 * With large text the button can leave the end of the row, so the panel slides to stay on the page
 * (`placePanel`, SAG-280). It closes with Escape (which gives the focus back to the
 * button), with a click outside and when the route changes, since the links to the router's pages do
 * not load a new document.
 */
export function Navbar({
  savedTheme,
  signedIn,
  isAdmin = false,
  username = null,
  avatarUrl = null,
  unread: unreadCount = 0,
}: {
  savedTheme: Theme | null;
  signedIn: boolean;
  /** An administrator also finds the administration in the account links (SAG-95). */
  isAdmin?: boolean;
  /** The username of the person, for the link "Perfil" of the account (SAG-114). */
  username?: string | null;
  /** The picture of the person (SAG-109), for the account menu and the panel of a phone. */
  avatarUrl?: string | null;
  /** Unread notifications (SAG-102), 100 or more meaning "more than 99". Zero draws nothing. */
  unread?: number;
}) {
  const { t } = useTranslation();
  const lp = useLocalizedPath();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  // The route the panel was last looked at on: another route closes it.
  const [openOn, setOpenOn] = useState(pathname);
  if (openOn !== pathname) {
    setOpenOn(pathname);
    setOpen(false);
  }
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    }
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target))
        setOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  // Places the open panel, and again when the window changes (a turned phone moves the button).
  useLayoutEffect(() => {
    const element = panel.current;
    const anchor = button.current;
    // Each opening places it again, so a closed panel keeps its last place.
    if (!open || !element || !anchor) return;
    const place = () => placePanel(element, anchor);
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  // A visitor has none, whatever the page was given.
  const unread = signedIn ? unreadCount : 0;
  // 99 is the most the header counts to; one more says "99+".
  const shown = cappedCount(unread);
  const navItems: NavItem[] = [
    { icon: House, label: t("nav.home"), to: lp("/") },
    { icon: Search, label: t("nav.search"), to: "/search" },
    { icon: Layers, label: t("nav.sagas"), to: lp("/sagas") },
    { icon: TrendingUp, label: t("nav.trending"), to: lp("/trending") },
    ...(signedIn
      ? [
          {
            icon: Library,
            label: t("nav.library"),
            to: "/library",
            session: true,
          },
          { icon: Users, label: t("nav.social"), to: "/social" },
          {
            icon: Bell,
            label: t("nav.notifications"),
            to: "/notifications",
            session: true,
            badge: unread,
            phoneOnly: true,
          },
          {
            icon: Sparkles,
            label: t("nav.recommendations"),
            to: "/recommendations",
          },
        ]
      : []),
  ];

  return (
    <header data-chrome className="bg-surface-raised border-border border-b">
      <div className="container mx-auto flex flex-wrap items-center gap-x-2 gap-y-2 px-4 py-3 xl:gap-x-4">
        <Link
          to={lp("/")}
          className="text-accent mr-auto flex min-h-10 items-center gap-2 text-xl font-bold sm:text-2xl xl:order-1 xl:mr-0"
        >
          <LogoMark className="h-8 w-8 shrink-0" />
          <AppName name={t("app.name")} />
        </Link>
        <div className="flex items-center gap-2 max-[360px]:order-3 max-[360px]:basis-full xl:order-3 xl:gap-4">
          <LanguageSwitcher />
          <ThemeSwitch saved={savedTheme} />
        </div>
        {/* The button and the panel share a box, so the panel opens right under the button. Wide
            screens draw neither the box nor the button, only the links of the panel. */}
        <div className="relative max-[360px]:order-2 xl:contents">
          <button
            ref={button}
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((value) => !value)}
            className={`border-input-edge text-fg-muted hover:text-accent hover:bg-fg/10 flex min-h-10 items-center gap-2 rounded-md border px-2 py-2 font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 min-[420px]:px-3 xl:hidden ${focusClass}`}
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              className="size-5"
              fill="currentColor"
            >
              <path d="M3 5.25A.75.75 0 0 1 3.75 4.5h12.5a.75.75 0 0 1 0 1.5H3.75A.75.75 0 0 1 3 5.25Zm0 4.75a.75.75 0 0 1 .75-.75h12.5a.75.75 0 0 1 0 1.5H3.75A.75.75 0 0 1 3 10Zm.75 4a.75.75 0 0 0 0 1.5h12.5a.75.75 0 0 0 0-1.5H3.75Z" />
            </svg>
            {/* Below 420 px only the icon is drawn; the word is still the name of the button. */}
            <span className="max-[420px]:sr-only">{t("nav.menu")}</span>
            {/* The count of what is unread, since the link is in the panel. It hangs over the corner,
                so it adds no width to the row. */}
            {unread > 0 ? (
              <>
                <CountBubble shown={shown} className="xl:hidden" />
                <span className="sr-only">{t("nav.pending", { shown })}</span>
              </>
            ) : null}
          </button>
          <div
            ref={panel}
            id={panelId}
            className={`border-border bg-surface-raised absolute top-full left-0 z-50 mt-2 w-[min(20rem,calc(100vw-2rem))] flex-col max-xl:@container gap-2 rounded-md border p-2 shadow-lg xl:contents ${
              open ? "flex" : "hidden"
            }`}
          >
            <nav aria-label={t("nav.label")} className="xl:order-2 xl:ml-auto">
              <ul className="flex flex-col gap-1 xl:flex-row xl:gap-2">
                {navItems.map((item) => {
                  const active =
                    pathname === item.to ||
                    (item.to !== "/" && pathname.startsWith(`${item.to}/`));
                  return (
                    <li
                      key={item.to}
                      className={item.phoneOnly ? "xl:hidden" : undefined}
                    >
                      {item.session ? (
                        <a
                          href={item.to}
                          aria-current={active ? "page" : undefined}
                          className={linkClass(active)}
                        >
                          <NavIcon icon={item.icon} />
                          {item.label}
                          {item.badge ? (
                            <>
                              <span
                                aria-hidden="true"
                                className="bg-accent text-accent-fg inline-block min-w-6 shrink-0 rounded-full px-1.5 text-center text-sm font-bold"
                              >
                                {shown}
                              </span>
                              <span className="sr-only">
                                {t("nav.pending", { shown })}
                              </span>
                            </>
                          ) : null}
                        </a>
                      ) : (
                        <NavLink
                          to={item.to}
                          end
                          className={({ isActive }) => linkClass(isActive)}
                        >
                          <NavIcon icon={item.icon} />
                          {item.label}
                        </NavLink>
                      )}
                    </li>
                  );
                })}
              </ul>
            </nav>
            {/* On a phone the account is part of the panel, after a divider. */}
            <ul className="border-border flex flex-col gap-1 border-t pt-2 xl:hidden">
              {signedIn ? (
                <AccountLinks
                  isAdmin={isAdmin}
                  username={username}
                  avatarUrl={avatarUrl}
                  withAvatar
                  itemClass={accountItemClass}
                />
              ) : (
                <>
                  <li>
                    <a
                      href="/sign-in"
                      rel="nofollow"
                      className={accountItemClass}
                    >
                      <AccountItemLabel icon={LogIn}>
                        {t("nav.signIn")}
                      </AccountItemLabel>
                    </a>
                  </li>
                  <li>
                    <a
                      href="/sign-up"
                      rel="nofollow"
                      className={accountItemClass}
                    >
                      <AccountItemLabel icon={UserPlus}>
                        {t("nav.signUp")}
                      </AccountItemLabel>
                    </a>
                  </li>
                </>
              )}
            </ul>
          </div>
        </div>
        {/* Wide screens: the account is at the end of the row, as before. */}
        <div className="hidden xl:order-4 xl:flex xl:items-center xl:gap-2">
          {signedIn ? (
            <>
              <NotificationBell unread={unread} />
              <AccountMenu
                isAdmin={isAdmin}
                username={username}
                avatarUrl={avatarUrl}
              />
            </>
          ) : (
            // Plain anchors: the sign-in and sign-up pages have their own, wider security policy,
            // which only a new document gets.
            <div className="flex items-center gap-2">
              <a href="/sign-in" rel="nofollow" className={authLinkClass}>
                {t("nav.signIn")}
              </a>
              <a href="/sign-up" rel="nofollow" className={signUpClass}>
                {t("nav.signUp")}
              </a>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
