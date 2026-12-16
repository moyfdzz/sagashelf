# ADR-088: Workers Paid, with an account spending limit and no per-request CPU guard

- **Status:** Accepted
- **Date:** 2026-12-16
- **Implementation:** Done (SAG-321): the owner bought Workers Paid on 2026-12-15 and set the spending controls on 2026-12-16; no code or configuration changed
- **Tickets:** SAG-321, SAG-265
- **Related:** [ADR-001](001-runtime-react-router-on-workers.md), [ADR-003](003-auth-clerk.md), [ADR-007](007-background-work-cron-and-outbox.md)

## Context

ADR-001 chose the Workers Free plan and named the paid plan as the fallback "if the limit becomes a real problem". The Free plan allows 10 ms of CPU time per request and per Cron Trigger. A request that goes over consistently on an isolate is stopped: the visitor gets Cloudflare error 1102, "Worker exceeded resource limits", and the log says `outcome: exceededCpu`.

It became a real problem:

- **No route fits in 10 ms.** `wrangler tail` on production, 2026-12-11 (175 events, quiet traffic): `/api/health` median 21 ms, `/` median 77 ms, title pages median 99 ms, the fixed pages up to about 220 ms, the crons 15 to 55 ms. Everything passed only while traffic was sparse. ADR-003 had already measured 30 to 100 ms per rendered page and judged that going under 10 ms is not realistic.
- **Bursts took the site down.** Staging answered 1102 on every page for about a minute on 2026-12-04, after one person's burst of requests. Production answered 1102 on title pages for about half an hour on 2026-12-09, during a verified AI-search crawler's visit (one request every ~5 s). It did again on 2026-12-15 on library entries and searches, after a minute of ordinary use at a fast pace. Cloudflare's daily email reported more than 100 overruns in 24 hours.
- **Production, last 7 days up to 2026-12-16** (Workers Observability, count by `$workers.outcome`): `ok` 42,079, `exceededCpu` 3,692, `canceled` 15. The overruns came in two bursts, on 2026-12-09 and on the night of 2026-12-13 to 14. There were none after the upgrade, including during the biggest burst of the week (a peak of about 7,000 requests in one interval of the chart, on the night of 2026-12-15 to 16).

## Decision

- **Workers Paid (Standard usage model)** for the account, since 2026-12-15. It costs at least US$5 a month and includes 10 million requests and 30 million CPU milliseconds a month. CPU time per request and per Cron Trigger is 30 s by default.
- **No `limits.cpu_ms` in `wrangler.jsonc`.** The 30 s default stays. A lower guard (300 ms was weighed) would bring back 1102 for a slow page under load, which is the failure this decision removes. The cost risk is handled per account instead, below.
- **Spending controls in Billing > Spend Management** (the "Workers spending controls" dialog), set by the owner on 2026-12-16:
  - an **email alert** when usage charges reach a threshold;
  - a **spending limit** ("Block usage") of **US$1** of usage charges per billing period, to watch the first months (set at US$6 on 2026-12-16, lowered to US$1 the same day). The limit counts request and CPU charges beyond what the plan includes. It does not count the US$5 subscription.
- No code change. Pages stay as light as before; making them cheaper is still worth doing, but it is no longer what keeps the site up.

## Alternatives considered

- **Stay on Free and make every route cost under 10 ms.** Not realistic: React rendering alone takes more than that on most pages (ADR-003), and the limit also applies to the crons.
- **Stay on Free and throttle crawlers.** It would protect against one source of bursts, but the 1102 of 2026-12-15 came from a single signed-in person. Real visitors would still get it.
- **Workers Paid with `limits.cpu_ms` at 300 ms.** It caps the cost of one runaway request, but the spending limit already caps the bill for the account. The guard adds another way to answer 1102. The owner chose not to have it (2026-12-13).
- **Workers Paid with no spending limit.** It is the safest for availability, but nothing stops an abnormal bill. The owner chose a low limit while the real usage is learned.

## Consequences

- **Better:** a request may use up to 30 s of CPU, so bursts no longer answer 1102. The plan also raises other limits that shaped earlier decisions: Cron Triggers per account 5 → 1,000, subrequests per invocation 50 → 10,000, CPU per Cron Trigger 10 ms → 30 s (15 min for intervals of 1 hour or more). Memory stays at 128 MB per isolate and the Worker size at 64 MiB uncompressed.
- **Costs:** US$5 a month, plus US$0.30 per extra million requests and US$0.02 per extra million CPU milliseconds. At the current ~100 ms per page, the included 30 million CPU ms cover about 300,000 rendered pages a month.
- **New risk, the spending limit:** when usage charges reach it, Cloudflare rejects every invocation of **every Worker of the account** (HTTP requests, Cron Triggers, calls between Workers) until the next billing period starts. Visitors get error **1103**. Static files keep being served. Cloudflare also says reporting and blocking take time, so the limit is not an exact maximum. A 1103 in production means: look at Billing > Spend Management first.
- **Unchanged:** a Worker that passes its (now much higher) CPU limit still answers 1102 with `exceededCpu`, so Observability stays the place to watch.
- ADR-001, ADR-003 and ADR-007 describe the Free plan limits as they were; each carries a note pointing here. `docs/architecture.md` lists the Paid limits.

## Open questions

- **Whether US$1 is the right limit.** The owner reviews it after the first billing period, with the usage figures of Billing. Raise it if real traffic gets close to it: reaching it takes the whole account down.
- **The threshold of the email alert.** It is set, but its amount is not recorded here.

## References

- Cloudflare Workers limits, <https://developers.cloudflare.com/workers/platform/limits/> (page dated 2026-12-15, read 2026-12-16)
- Cloudflare Workers pricing, <https://developers.cloudflare.com/workers/platform/pricing/> (page dated 2026-12-08, read 2026-12-16)
- Cloudflare Workers spend management, <https://developers.cloudflare.com/workers/platform/spend-management/> (page dated 2026-11-13, read 2026-12-16)
- Production measurements and logs: SAG-321 (2026-12-04 to 2026-12-16)
