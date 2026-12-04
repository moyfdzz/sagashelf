# The header: what fits, and how it was measured

`app/components/Navbar.tsx` keeps only what a reader of the code needs now. This page keeps the measures behind its widths, so a new link, a larger icon or a wider word can be checked against them. Moved out of the comment of `Navbar` by SAG-280.

Every measure was taken on the development machine (Windows fonts). The CI runs Linux, whose fonts are wider, so a phone or the CI can differ by a few pixels, and more with large text. How to measure again is in `.claude/rules/ui.md` (the header).

## On a phone (below 1280 px)

Measured on 2026-11-03 (SAG-96, SAG-104):

| Piece                 | Width                           |
| --------------------- | ------------------------------- |
| The logo and the name | 151 px                          |
| The language switch   | 69 px                           |
| The theme button      | 36 px                           |
| The "Menu" button     | 96 px with its word, 38 without |
| Gutter, on each side  | 16 px                           |
| Between the pieces    | 8 px                            |

With the word the row needs 408 px, so the word is shown from 420 px (a little room to spare). With only the icon it needs 350 px, so the row stays whole from 360 px. Below that the switches go to a second row, as they did before SAG-104.

Measured again on 2026-12-04 (SAG-316), so the figures above are older: the row with only the icon needs 336 px with the app's font (logo 133, switches 117, button 38), 346 px with Arial and 363 px with Verdana (logo 152, switches 125); with the word it needs 394, 404 and 428 px (the button 96 px, 103 with Verdana). A sweep of every width from 300 to 1279 px, in both languages, looked for the "Menu" button alone on a row under the logo: none with the app's font or with Arial; with Verdana from 360 to 377 px (the icon) and from 420 to 442 px (the word). Nothing leaves the page in either case. Phone fonts (Roboto, SF) are no wider than Arial, and Android's larger text is applied as a zoom of the page, which only narrows the window. So the layout stays (owner's decision, SAG-316), and `e2e/header-narrow.spec.ts` asks for one row at 360 and 420 px with Arial forced (Liberation Sans on Linux, the CI included), and at 400 px with the app's font.

With large text (SAG-280, 2026-11-24), the logo and the name were 292 px at 320 px with the text at 220%, 7 px wider than the page. Now the name can break between "Saga" and "Shelf" when, and only when, it has no room. The "Menu" button can then leave the end of its row (to the left, or the middle of a wider window), so its panel, which keeps its right edge on the button's, slides to stay inside the gutter of the page; in the panel the icons hide and long words break with a hyphen when the panel is narrower than 12rem, which only large text makes.

## On the wide row (from 1280 px)

- **2026-11-04.** The Spanish word "Notificaciones" with a count of three digits needed 1274 px inside the 1248 px that 1280 gives, so the links have 8 px of padding on each side from 1280 px up (12 px on a phone, where the panel needs the room to be tapped).
- **2026-11-05.** "Social" (SAG-115) did not fit in the 22 px that were left, so from 1280 px up the links are 16 px instead of 18. With all of that, at 1280 px: one row, with about 16 px to spare in Spanish and 49 in English. The row has the same width up to 1535 px. From 1536 px the row is 256 px wider, so the links are 18 px again (SAG-139), with about 206 px to spare in Spanish and 243 in English. A picture in place of the word "Cuenta" (SAG-109) makes the account button 31 px narrower in Spanish and 40 in English.
- **2026-11-12.** "Trending" (SAG-261) took the place of "Statistics", which moved to the account links, because the wide row had no room for one more link. Measured by drawing the header and finding the narrowest window where it stays on one row: the same width before and after the change, in Spanish and in English, with 0, 5 and 150 notifications. The same measure found that the Spanish row of a signed-in person with at least one unread notification already wrapped to two rows between 1280 and 1535 px, which the numbers above did not say.
- **SAG-157.** Each link has an icon in front of the word in the panel of a phone, and in the wide row only from 1536 px; from 1280 to 1535 px the links are words only.
- **2026-11-13 (SAG-263).** The link to the notifications became a bell with the count in a small circle over its corner, at the end of the row next to the account. Measured with the real scrollbar strip (15 px, Chromium without `--hide-scrollbars`) and a signed-in person, the free room in the row is the same with no unread and with "99+", since the circle hangs over the corner:

  | Window                   | Spanish | English |
  | ------------------------ | ------- | ------- |
  | 1280 px                  | 96 px   | 124 px  |
  | 1535 px                  | 111 px  | 139 px  |
  | 1536 px (with the icons) | 139 px  | 169 px  |

  Before the bell the room was 13, 28 and 69 px in Spanish with no unread, and the Spanish row with "99+" wrapped to two rows from 1280 to 1535 px.

The row has no more room above 1536 px (the container stops there). The CI keeps a floor of 20 px of room at 1280, 1535, 1536 and 1920 px (`e2e/components.spec.ts`), since Linux measured 38 px at 1280 px where Windows measured 111. The icons of the account links are in `AccountLinks`; they are in a menu, so their width does not matter.
