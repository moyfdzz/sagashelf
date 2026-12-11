# ADR-084: Uploaded profile pictures in R2, on our domain, so Cloudflare compares them with known CSAM

- **Status:** Accepted
- **Date:** 2026-12-08
- **Implementation:** Done (SAG-329), not tried in production yet
- **Tickets:** SAG-329, SAG-141, SAG-330
- **Supersedes in part:** [ADR-037](037-profile-pictures.md) (where an uploaded picture is stored; the checks before saving stay)

## Context

A profile picture is checked for sexual content before it is saved ([ADR-037](037-profile-pictures.md)), but nothing recognized known child sexual abuse material. SAG-141 looked for a way that is free and needs no company:

- **Cloudflare's CSAM Scanning Tool** is free on every plan and, since 2025-02-04, asks only a verified email (no NCMEC credentials). It "will compare content served for your website through the Cloudflare cache to known lists of CSAM", with fuzzy hashes of lists such as NCMEC's. A match blocks the address with a `451` "if possible" and sends a daily email with the paths.
- Uploaded pictures were stored in Clerk and served from `img.clerk.com`. That host answers from Cloudflare, but from **Clerk's zone**, so only Clerk could scan there. Clerk publishes nothing about scanning images, and its terms put end-user content on the customer ("Customer is solely responsible for ... all Customer Data"; "Company has no obligation to monitor").
- Serving them through the Worker would not do: the Workers Cache API "differs from Cloudflare's Global CDN" and is local to a data center, and whether it is scanned is undocumented. A `fetch()` from the Worker to another Cloudflare zone reads through that zone's cache, so proxying `img.clerk.com` puts nothing in ours.
- **R2 with a custom domain** serves files through the normal cache of the zone. Cloudflare's pages do not name R2 next to the tool. A Cloudflare Community answer (not staff) says the scan "is independent of origin and definitely includes R2 content served over a custom domain", and that what the cache cannot keep (size, type) is not scanned. Another project reached the same conclusion on its own.

The owner decided on 2026-12-08 to move uploads to R2. There are no real users yet, so the pictures already in Clerk were not copied.

## Decision

**A picture uploaded here is a JPEG in the R2 bucket `sagashelf-pictures`, served from `img.sagashelf.app`** straight through the cache of the zone, never through the Worker (`server/pictures/store.ts`). Each file gets a random name (`p/<uuid>.jpg`), so nobody can guess another one and a new picture is a new address. It is saved with `Content-Type: image/jpeg` and `Cache-Control: public, max-age=86400`: a response the cache does not keep is not scanned.

**Only a JPEG is stored.** The page always sends one; a PNG or a WebP can only come from a direct request, and whether the scan reads WebP is unanswered. They are refused with `invalid_type`, before the try of the day is spent.

**`users.picture_key`** (migration `0057`) holds the name of the file. `avatar_url` holds its address, so the 38 readers of the picture did not change. While `picture_key` is set, an event of Clerk (`user.updated`) and `applyAvatar` keep `avatar_url` and `has_own_picture`, or the person's picture would become the one of Clerk or Google again.

**The order of the writes** keeps a file that nothing shows from being linked, and leaves at worst a file nobody links:

- Upload: Sightengine, the record, the file, then the row (`applyStoredPicture`), which gives back the name it replaced in the same statement; that file is deleted afterwards. If the row cannot be written, or the account was erased meanwhile, the new file is deleted.
- Removal by the person: Clerk is asked for its own picture (`getUser`), the row goes back to it and forgets the name (`clearStoredPicture`), and only then is the file deleted.
- Removal by an administrator acts on **the address that was reported**, never on the file the person has now: a report keeps the address, and the person may have uploaded another picture since. If that address is a file of the bucket (`storedKeyOf`), the person goes back to the picture of Clerk only while that file is still theirs, the file is deleted, and Clerk keeps its own picture; otherwise the picture is deleted in Clerk, as before, and a file of R2 the person has now stays. Only the hidden address that was reported is forgotten, and the picture of Clerk is not shown if another report hid it.
- Erasing the account: the name of the file and the hidden address are read before the erasure, which forgets both, and their files go after it, from the settings or from Clerk's `user.deleted`.
- A failed delete is logged (`picture.delete_failed`, the name only) and the request still succeeds.

**A hidden picture keeps its file until the report is answered**, as it kept it in Clerk: restoring it needs the file, and a real case must be kept (SAG-330). A new upload or the person's own removal does not delete it (`keyIsHiddenSql`, the one place that says whether `picture_key` is the hidden file); removing it from the panel does. Its address stays reachable for whoever has it; if it matches, the tool blocks it. Restoring it after the person uploaded another picture leaves its file unlinked.

**The CSP** adds the `PICTURES_ORIGIN` of the deployment to `img-src`, and keeps `https://img.clerk.com` for the pictures that come with an account. Staging has its own bucket and `img-staging.sagashelf.app`. Previews and local development declare no bucket or get none (`getPictureStore` answers null outside production and staging), so the upload is not offered there, like without the keys of Sightengine.

**The owner turns the tool on** in the dashboard (Caching, Configuration, CSAM Scanning Tool) and checks `cf-cache-status: HIT` on a picture ([edge setup, section 22](../edge-setup.md)). Scenario G of the [incident plan](../incident-plan.md) says what to do with a match.

## Alternatives considered

- **Keep Clerk and ask Clerk.** Nothing published says Clerk scans, and its terms say it need not. Rejected.
- **Serve the pictures of Clerk through the Worker.** The fetch reads Clerk's cache, and the Cache API is not the CDN cache. Rejected.
- **Copy the pictures already in Clerk to R2.** There are no real users; it would be a script with its own risk. Not done.
- **Accept PNG and WebP.** Nothing confirms WebP is scanned, and the page never sends either. Rejected.
- **A short cache time, or purging on delete.** A purge needs an API token, a new secret. One day was chosen: a deleted picture is linked by no page.
- **PhotoDNA, Google Content Safety.** Both ask for an organization (SAG-141, SAG-143).

## Consequences

- An uploaded picture is compared with the lists of known CSAM, if the community answer is right. It still recognizes no new material, drawings or AI images: those depend on Sightengine, reports and the panel.
- The browser of whoever sees an uploaded picture connects to our domain, not to Clerk. Pictures that came with the account still go to `img.clerk.com`.
- A deleted picture can still be opened for up to a day by whoever kept its exact address.
- Removing an uploaded picture shows the picture of Clerk again: the one of Google, a generated image, or a picture uploaded to Clerk before SAG-329, which was not deleted and is not scanned. Only test accounts had those.
- A deploy fails while a bucket of `wrangler.jsonc` does not exist: they are created before the merge.
- Cloudflare says a site owner likely must keep the content and the records of a match for one year; a confirmed case now holds the records that long, while the file is still deleted ([ADR-086](086-hold-the-records-of-a-confirmed-case.md)).

## Open questions

- Whether the tool scans R2 behind a custom domain is a community answer, not Cloudflare's. A `cf-cache-status: HIT` proves the cache keeps the file, not that it was hashed; there is no safe test of a match.
- Whether WebP is scanned (no answer). Only JPEG is stored, so it does not matter yet.

## References

Read on 2026-12-08.

- Cloudflare: [CSAM Scanning Tool](https://developers.cloudflare.com/cache/reference/csam-scanning/), [changelog of 2025-02-04](https://developers.cloudflare.com/changelog/post/2025-02-04-easier-onboarding-for-csam-scanning-tool/), [blog of 2025](https://blog.cloudflare.com/a-simpler-path-to-a-safer-internet-an-update-to-our-csam-scanning-tool/), [Blocked content](https://developers.cloudflare.com/fundamentals/reference/report-abuse/blocked-content/), [cache of an R2 bucket](https://developers.cloudflare.com/cache/interaction-cloudflare-products/r2/), [Workers Cache API](https://developers.cloudflare.com/workers/runtime-apis/cache/), [how the cache works with Workers](https://developers.cloudflare.com/workers/reference/how-the-cache-works/).
- Cloudflare Community (not staff): [R2 over a custom domain](https://community.cloudflare.com/t/does-csam-scanning-tool-cover-r2-objects-served-via-a-proxied-custom-domain/942172), [images served by a Worker](https://community.cloudflare.com/t/csam-scanning-tool-does-it-cover-images-served-by-a-worker-from-an-outside-origin/974643), [WebP](https://community.cloudflare.com/t/does-the-csam-scanning-tool-scan-webp-images/975933). The threads answer 403 to automated readers; the R2 answer was read from a search result.
- Clerk: [terms](https://clerk.com/legal/terms) (2026-10-01), [DPA](https://clerk.com/legal/dpa), [updateUserProfileImage](https://clerk.com/docs/reference/backend/user/update-user-profile-image).
