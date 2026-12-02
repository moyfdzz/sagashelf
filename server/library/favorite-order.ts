import type { SqlExecutor } from "../db/clerk-sync";
import { moveFavorite, unpinFavorite } from "../db/favorite-places";
import { favoriteOrderSchema } from "./schema";
import { type FavoriteOrderNotice } from "./values";

/**
 * What a form of the page that orders the pinned favorites does (SAG-275): move one a place up or
 * down, or take it off the profile. The person is the one of the session. A favorite that is no
 * longer pinned (a form of an old page) is not an error: the page shows what is saved now. Null
 * when the form is not one of the page.
 */
export async function runFavoriteOrderAction(
  db: SqlExecutor,
  userId: string,
  form: Record<string, FormDataEntryValue>,
): Promise<FavoriteOrderNotice | null> {
  const parsed = favoriteOrderSchema.safeParse(form);
  if (!parsed.success) return null;
  const { data } = parsed;
  const outcome =
    data.intent === "move"
      ? await moveFavorite(db, userId, data.mediaId, data.direction)
      : await unpinFavorite(db, userId, data.mediaId);
  if (outcome === "conflict") return "conflict";
  // Not pinned any more (unpinned or unmarked in another tab): nothing was saved, and the page
  // shows what is saved now.
  if (outcome === "missing") return "gone";
  return data.intent === "move" ? "moved" : "unpinned";
}
