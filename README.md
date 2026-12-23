# SagaShelf

**[sagashelf.app](https://sagashelf.app)** · Status: **live, in active development**

SagaShelf is a personal, non-commercial portfolio project: a web app to search, track and share anime, movies, series, books and manga. Its signature feature is **sagas**: one page per story across every format (for example, Dune as books and films, or Attack on Titan as manga, anime and films) with your progress in each.

## What works today

- Search for movies, series, anime, books and manga, with a page for each title (synopsis, seasons and episodes, authors, genres, credits). Movie, series and anime data comes from TMDB, book data from Open Library (with Google Books results, shown and never saved, when Open Library cannot answer) and manga data from MangaDex (the number of volumes of a manga from Wikidata; MangaUpdates is built but switched off, ADR-089). A title is also found by its name in the other language of the site, which the result shows in parentheses ("Inside Out (Intensa-Mente)"). A title also lists its other formats (the anime of a manga, its film), which come from Wikidata. A page of recommendations, with a tab for each type, offers titles of the catalog by the genres you liked and the works you lack of the sagas you started. A series or an anime shows the date of its next episode (from TVmaze). A saga page (for example _Attack on Titan_) groups every format of a story in order, with your progress in each; a public list at `/sagas` finds a saga by name, and `/sitemap.xml` lists every public page, in both languages, for search engines; 21 sagas are curated in `server/sagas/curated.ts`, and an administrator (Google with 2-step verification) can create, edit and publish sagas on a private screen, where the sagas that Wikidata suggests wait as drafts.
- A personal library: statuses, progress (episodes, or pages, chapters and volumes for books and manga), scores, private notes, and a history of the times you watched a title, and quick actions without opening the entry: a +1 on each row of the library to add an episode, page, chapter or volume, and, on a title page, add it, change its status and count one more. A result of the search can be added to the library without opening it. It has tabs by type, search, filters, sort and list or grid views. Any title can be marked as a favorite: the favorites have a section of their own at the top of the library, and the profile shows 12 of them that the visitor may see, with a link to all of them: first the ones you pinned, in the order you chose, then the newest you marked (ADR-069).
- A private statistics page: titles completed, episodes watched, days of content (watched and pending), scores, years, types, statuses, the best scored, your activity by month, the titles you spent the most time on, what you watched again, time and score by type, your best year and month, how long you take to finish something what has been planned the longest, and the time, the titles and the best scores of each genre (with a link to the titles of that genre in your library), and the same numbers for one type only (tabs for movies, series, anime, books and manga), drawn as charts that also have a table of numbers or write their numbers.
- A public page `/trending` with what the people of SagaShelf add, complete and rate most (only public entries of public profiles, and a title needs at least 3 people), by type and by period (the last week, month or year, or a past year), and what is trending in the world this week for movies, series and anime (from TMDB, kept at the edge for an hour).
- Accounts with Clerk (email or Google), a profile with a privacy level, a username you can change, and a time zone that decides the times you see and which day is saved when you start or finish a title (Mexico City when none is chosen); days with no time, such as a viewing or an air date, read the same everywhere (ADR-068).
- Your data is yours: download a copy of it, restore your library from that copy, bring in a library from Simkl or from a CSV of another app (movies, series and anime are found by name and year), or delete your account and everything in it.
- Alerts in Discord: connect a webhook of a channel in your settings (the page "Discord alerts"), send a test message to check it, and tick "new episodes" to get one message when an episode of a series or anime you have as "In progress" comes out (it can arrive up to an hour later), and turn the alerts off for a single title from its page in your library. A webhook that fails turns itself off and says why.
- Profiles: a public page for each person (`/u/<username>`) with their name, picture, bio, counts and the parts of their library they chose to share, lists of followers, people followed and friends, and buttons to follow, mute and block. A profile can be Public, Private (others see only the name and the picture and can send a follow request, which the owner answers in the notifications) or Total privacy (nobody sees it), and the privacy policy says who sees what. Blocked and muted people are managed in the settings.
- Adult content: an optional setting, turned on after confirming you are 18 or older, shows the manga that MangaDex rates as erotic; while it is off those titles are hidden everywhere, never deleted. Explicit pornography is never shown, from any source ([ADR-059](docs/adr/059-no-pornography.md)).
- Activity feed: the page `/social` shows, under the search of people, what people did with their titles (started, advanced, finished, dropped, rated, reviewed), 20 at a time, in two tabs: Following (the people you follow and your own) and Everyone (the community, only what a stranger may see, never accounts less than a day old). Each event shows only to whom the strictest of its title's level and its profile allows, and stops showing if either becomes more private. You can like the events of others in both tabs; the author is told in the inbox, everyone else sees only the count (ADR-055, ADR-062).
- Reviews: once a title is in progress, paused, completed or dropped, you can write a review of it (500 to 5000 characters, plain text, no links), mark it as having spoilers, choose who sees it, and edit or delete it; its score is the one of your library. The title page shows the reviews you may see, yours first and then the most liked or the newest, ten a page, and anybody who sees a review can like it. A new review is also an event of the feed. The reviews of an account less than a day old show only to their author until then, the same text cannot be published on two titles, and a person can write ten new reviews an hour (ADR-053, ADR-056).
- Profile pictures: each person can upload one from the settings. The browser shrinks it, the server checks its real type, and a moderation service checks it for sexual content before it is saved (ADR-037). It is stored in Cloudflare R2 and served from our own domain, where Cloudflare compares it with lists of known child sexual abuse material (ADR-084).
- Reports: from a profile, a signed-in person can report a picture or a user with a category and a reason, and cancel it while nobody has reviewed it (after an answer they can report the same thing again). The administrator gets a notification, and a picture reported for sexual content with minors stops showing at once. Each upload try leaves a record for 90 days (ADR-038). An administrator reviews the open reports and the refused uploads at `/admin/moderation`: dismiss, restore a hidden picture or remove it, warn a person (a notification), suspend or ban an account (the app refuses it from the next request and shows a page that says why; a ban also bans it in Clerk when its plan allows that, and hides the profile), and lift it later, from a report or by typing a username when nobody reported it. Each action is audited, and a hidden picture stays hidden when Clerk sends its events again (ADR-039, ADR-040).
- Contact: a page (`/contact`, linked in the footer) to send feedback, report a problem or ask for help, as a visitor or signed in. The messages are kept 90 days, an administrator reads and handles them at `/admin/messages`, and the privacy policy says how they are kept (ADR-044).
- Lists (in progress): a signed-in person can make up to 50 lists (`/lists`, and `/lists/new` to make one), name them, describe them, choose who may see them (Public, Friends or Private, private by default) and delete them after confirming. A list holds up to 200 titles: they are added from the page of a title or from the entry of the library (a list to choose and a button), and on the page of the list each one can be moved up or down, removed or given a note that only you see. Showing lists on the profile comes next (ADR-045).
- Your own titles: a title no catalog has can be added at `/library/custom` (title, type, year and number of parts, up to 100 a person). It is private and goes into your library like any other, with its progress. You can edit it, delete it, and suggest it: once an administrator approves it in the moderation tab "Títulos sugeridos", others can read its name in your lists and profile, never in the search (ADR-071).
- Notifications inside the app: the same episodes show up in the page "Notifications" (`/notifications`) even if you have no webhook, with the number of unread ones in the header (on a phone, on the menu button), "Mark as read" and "Mark all as read". The page also tells you when somebody starts following you and when somebody accepts your follow request, with a link to their profile, never for somebody you muted, blocked or who is now hidden. It also tells you who liked one of your events or reviews, one line per event ("@ana and 3 more people liked your review of ..."), counting nobody you muted or blocked and never naming a hidden profile. They are kept 30 days and are part of your export and your account deletion.
- Spanish (default) and English, light and dark mode, responsive on phone, tablet and desktop.

## Planned

- Sagas that group every format of a story, with per-user progress
- The volumes of a manga, and more sources for series and anime
- Social layer: follow, follow requests, friends (mutual follows), block, public/friends/private profiles
- Trending pages, an admin dashboard, and signed webhooks for developers

The design behind each of them is in the [decision records](docs/adr/README.md).

## Tech stack

- TypeScript (strict), React Router v8 (framework mode, SSR), Tailwind CSS, Zod
- Cloudflare Workers, with a Cron Trigger that keeps the provider data fresh
- Postgres on Neon with Drizzle
- Clerk for accounts (passwords are never stored by this app)
- Vitest, Playwright and GitHub Actions

## Getting started

Requires Node 24 or newer (`.nvmrc`).

```bash
npm install
npm run dev        # http://localhost:5173
```

Other scripts: `npm run lint`, `npm run format`, `npm run typecheck`, `npm run test`, `npm run test:coverage`, `npm run test:e2e` (run `npx playwright install chromium` once), `npm run build`, and `npm run check` to run everything before a commit.

Commits follow Conventional Commits with the ticket as scope, for example `feat(SAG-12): add saga page`. Git hooks check staged files and the commit message. Every pull request runs the quality checks, the database tests, the end-to-end tests and the security scans in GitHub Actions.

## Documentation

- [Architecture overview](docs/architecture.md) with diagrams of the system, a request, search, webhooks, the data model and delivery
- [Decision records](docs/adr/README.md): why each major choice was made, what else was considered, and what it costs
- [Edge setup](docs/edge-setup.md): the Cloudflare and Clerk settings that live in dashboards and not in the code

## Database (local)

The database needs Docker. `npm run db:up` starts Postgres 18 on this computer, `npm run db:migrate` builds the schema, and `npm run db:seed` loads synthetic data (no real people). Staging, a second Worker where a feature is tried signed in before production, is described in [ADR-065](docs/adr/065-staging.md). `npm run test:integration` runs the tests that need Postgres, and `npm run check:full` runs every check.

For the app to use it, copy `.env.example` to `.dev.vars` and set `DATABASE_URL=postgres://sagashelf@127.0.0.1:5432/sagashelf`. Production and previews use Neon; their connection strings are Workers secrets and never go in a file.

## Security

Secrets never go in the repository. Copy `.env.example` to `.dev.vars` and fill it in locally; `.env*` files (except `.env.example`) and `.dev.vars*` are gitignored. Production values are Workers secrets.

## License

MIT. See the `LICENSE` file.

## Contact

- GitHub: [moyfdzz](https://github.com/moyfdzz)
- Email: contact@sagashelf.app
