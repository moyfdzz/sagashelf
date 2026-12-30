/**
 * Mounts one component alone in a page, for the keyboard and focus tests of `e2e/components.spec.ts`
 * (SAG-251). The pages that hold these components need a session, which the E2E job cannot have, so
 * each one is drawn here with a router and the texts of the app, and driven in a real Chromium.
 * `e2e/harness/global-setup.ts` bundles this file; nothing in the app imports it.
 */
import { createInstance } from "i18next";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  I18nextProvider,
  initReactI18next,
  useTranslation,
} from "react-i18next";
import {
  createMemoryRouter,
  Form,
  RouterProvider,
  useActionData,
  useLoaderData,
  useLocation,
  useNavigation,
  type ActionFunctionArgs,
  type LoaderFunctionArgs,
} from "react-router";

import { AccountMenu } from "~/components/AccountMenu";
import { ConfirmDialog } from "~/components/ConfirmDialog";
import { AlertsSection } from "~/components/library-entry/AlertsSection";
import { EntryForm } from "~/components/library-entry/EntryForm";
import { FavoriteButton } from "~/components/library-entry/FavoriteButton";
import { PinButton } from "~/components/library-entry/PinButton";
import { useEntryErrors } from "~/components/library-entry/shared";
import { Navbar } from "~/components/Navbar";
import { NotesPreview } from "~/components/NotesPreview";
import { SearchBox } from "~/components/SearchBox";
import { StatusRegion } from "~/components/StatusRegion";
import { startFocusAfterSubmit } from "~/lib/focus-after-submit";
import { resources } from "~/locales";
import { loadTranslation, useLanguageOf } from "~/locales/load";
import type { LibraryEntryData } from "~/routes/library.$mediaId";
import type { HarnessName } from "~/testing/harness-names";
import {
  libraryStatuses,
  notesMaxLength,
  viewingNotesMaxLength,
  visibilityLevels,
} from "~server/library/values";

const longNote = Array.from(
  { length: 30 },
  (_, i) => `Línea ${i + 1} de una nota larga.`,
).join("\n");

const titles = ["Naruto", "Naruto Shippuden", "Boruto"];

/** The answer of the search route to the suggestions, as the real loader shapes it. */
function searchLoader({ request }: LoaderFunctionArgs) {
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim();
  return {
    q,
    results:
      q.length < 2
        ? []
        : titles.map((title, index) => ({
            provider: "tmdb",
            externalId: `tv/${index}`,
            title,
            year: 2002 + index,
          })),
  };
}

/** The rows of a list, as the page of a list has them, each with its own form. */
let rows = ["Uno", "Dos", "Tres"];

function rowsLoader() {
  return { rows };
}

/** An answer that takes a moment, as a real save does, so the button is disabled meanwhile. */
async function saveAction({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  await new Promise((resolve) => setTimeout(resolve, 300));
  if (form.get("intent") === "mark") return null;
  if (form.get("intent") === "remove") {
    rows = rows.filter((row) => row !== form.get("id"));
    return null;
  }
  return { savedAt: Date.now() };
}

/** Rows that are removed one by one: the button pressed goes with its row. */
function RowForms() {
  const { rows: shown } = useLoaderData<typeof rowsLoader>();
  const saving = useNavigation().state === "submitting";
  return (
    <ul>
      {shown.map((row) => (
        <li key={row}>
          <Form method="post">
            <input type="hidden" name="intent" value="remove" />
            <input type="hidden" name="id" value={row} />
            <button type="submit" disabled={saving}>
              {`Quitar ${row}`}
            </button>
          </Form>
        </li>
      ))}
    </ul>
  );
}

/**
 * A form like the entry of the library (SAG-221): its button is disabled while it is sent, and it
 * is drawn again, keyed by what was saved, so the button that had the focus is replaced.
 */
function SaveForm() {
  const navigation = useNavigation();
  const answer = useActionData<typeof saveAction>();
  const saving = navigation.state === "submitting";
  return (
    <>
      <Form method="post" key={answer?.savedAt ?? 0}>
        <input type="hidden" name="intent" value="save" />
        <label>
          Nota <input name="note" />
        </label>
        <button type="submit" disabled={saving}>
          {saving ? "Guardando…" : "Guardar"}
        </button>
        {answer ? <p data-testid="saved">Guardado</p> : null}
      </Form>
      {/* A button that stays enabled while it sends, and is not drawn again. */}
      <Form method="post">
        <input type="hidden" name="intent" value="mark" />
        <button type="submit">Marcar</button>
      </Form>
      <RowForms />
    </>
  );
}

type Entry = LibraryEntryData["entry"];

/** How many episodes the title of the entry has: reaching them completes it, as the rules do. */
const entryEpisodes = 12;

/** What is saved of the entry: each form of its page changes its own part, as the real action does. */
let savedEntry: Entry = {
  mediaId: "0b0e3a52-6f1c-4d58-9c58-0d7f6f1f0a11",
  status: "in_progress",
  progress: 3,
  progressUnit: null,
  progressTotal: null,
  score: null,
  startedAt: null,
  finishedAt: null,
  notes: null,
  visibility: "public",
  notifyNewEpisodes: false,
  favorite: false,
  pinned: false,
};

function entryLoader() {
  return { entry: savedEntry };
}

async function entryAction({ request }: ActionFunctionArgs) {
  const form = await request.formData();
  const text = (name: string) => String(form.get(name) ?? "").trim() || null;
  await new Promise((resolve) => setTimeout(resolve, 100));
  const intent = String(form.get("intent"));
  if (intent === "favorite") {
    const favorite = form.get("favorite") === "on";
    savedEntry = {
      ...savedEntry,
      favorite,
      pinned: favorite && savedEntry.pinned,
    };
  } else if (intent === "pin") {
    savedEntry = { ...savedEntry, pinned: form.get("pin") === "on" };
  } else if (intent === "notify") {
    savedEntry = {
      ...savedEntry,
      notifyNewEpisodes: form.get("notify") === "on",
    };
  } else {
    const progress = Number(form.get("progress"));
    savedEntry = {
      ...savedEntry,
      status:
        progress >= entryEpisodes
          ? "completed"
          : (String(form.get("status")) as Entry["status"]),
      progress,
      score: form.get("score") ? Number(form.get("score")) : null,
      startedAt: text("startedAt"),
      finishedAt: text("finishedAt"),
      notes: text("notes"),
      visibility: String(form.get("visibility")) as Entry["visibility"],
    };
  }
  return { saved: intent, savedAt: Date.now() };
}

const entryLimits = {
  statuses: libraryStatuses,
  visibilityLevels,
  notesMax: notesMaxLength,
  viewingNotesMax: viewingNotesMaxLength,
};

/**
 * The forms of the page of an entry that load it again (SAG-366): the favorite, the pin, the
 * alerts and the entry itself, drawn as the page draws them, over a server that keeps what each saves.
 */
function EntryPage() {
  const { entry } = useLoaderData<typeof entryLoader>();
  const answer = useActionData<typeof entryAction>();
  const saving = useNavigation().state === "submitting";
  const errors = useEntryErrors({}, "anime");
  return (
    <main className="p-6">
      <FavoriteButton favorite={entry.favorite} saving={saving} />
      {entry.favorite ? (
        <PinButton pinned={entry.pinned} saving={saving} />
      ) : null}
      {answer ? <p data-testid="answer">{answer.saved}</p> : null}
      <EntryForm
        entry={entry}
        saved={entry}
        version="1"
        units={[]}
        total={entryEpisodes}
        progressAt={null}
        saving={saving}
        errors={errors}
        limits={entryLimits}
      />
      <AlertsSection entry={entry} saving={saving} news="episodes" />
    </main>
  );
}

/**
 * The language a page answers with changes without a reload when the profile is saved in another
 * one (SAG-306): the root calls `useLanguageOf` with it. The browser started with Spanish only.
 */
function LanguageSync() {
  const { t } = useTranslation();
  const [locale, setLocale] = useState("es");
  useLanguageOf(locale);
  return (
    <main className="space-y-4 p-6">
      <p data-testid="text">{t("errors.notFound.title")}</p>
      <button type="button" onClick={() => setLocale("en")}>
        English
      </button>
    </main>
  );
}

function Page({ name }: { name: HarnessName }) {
  const location = useLocation();
  // The header is drawn alone and at the full width of the window: inside the padding of the page
  // below it would be narrower than the real one, and a measure of its row would lie (SAG-263). It has
  // the widest count ("99+"), which is the case the width was measured for.
  if (name === "language") return <LanguageSync />;
  if (name === "header") {
    return (
      <Navbar savedTheme={null} signedIn username="ana_reads" unread={150} />
    );
  }
  const confirmOpen = new URLSearchParams(location.search).has("confirm");
  return (
    <main className="space-y-4 p-6">
      <button type="button" id="before">
        Antes
      </button>
      <p data-testid="where">{`${location.pathname}${location.search}`}</p>
      {name === "confirm" && confirmOpen ? (
        <ConfirmDialog
          title="¿Eliminar esta entrada?"
          message="Se quitará de tu biblioteca."
          cancelHref="/entry"
          cancelLabel="Cancelar"
        >
          <button type="button">Eliminar</button>
        </ConfirmDialog>
      ) : null}
      {name === "notes" ? (
        <NotesPreview
          title="Naruto"
          notes={longNote}
          entryHref="/library/abc"
        />
      ) : null}
      {name === "account" ? <AccountMenu username="ana_reads" /> : null}
      {name === "toast" ? (
        <StatusRegion message="Tu entrada se guardó." />
      ) : null}
      {name === "save" ? <SaveForm /> : null}
      {name === "search" ? (
        <SearchBox initialQuery="" type={undefined} />
      ) : null}
      <button type="button" id="after">
        Después
      </button>
    </main>
  );
}

async function mountHarness(name: HarnessName) {
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({
    // As the browser starts: with the text of the language it shows only (SAG-306).
    resources:
      name === "language"
        ? { es: { translation: await loadTranslation("es") } }
        : resources,
    lng: "es",
    fallbackLng: "es",
    interpolation: { escapeValue: false },
  });
  const router = createMemoryRouter(
    [
      { path: "/search", loader: searchLoader, element: <Page name={name} /> },
      {
        path: "/library-entry",
        loader: entryLoader,
        action: entryAction,
        element: <EntryPage />,
      },
      {
        path: "*",
        loader: rowsLoader,
        action: saveAction,
        element: <Page name={name} />,
      },
    ],
    {
      initialEntries: [
        name === "confirm"
          ? "/entry?confirm=1"
          : name === "entry"
            ? "/library-entry"
            : "/entry",
      ],
    },
  );
  // As the root of the app does (SAG-221).
  if (name === "save") startFocusAfterSubmit();
  const host = document.getElementById("root");
  if (!host) throw new Error("The page has no #root");
  createRoot(host).render(
    <I18nextProvider i18n={i18n}>
      <RouterProvider router={router} />
    </I18nextProvider>,
  );
}

(window as unknown as { mountHarness: typeof mountHarness }).mountHarness =
  mountHarness;
