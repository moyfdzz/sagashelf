-- SAG-275 (ADR-069): one person never has two favorites in the same place of the profile. A
-- constraint, not a unique index, so it can be DEFERRABLE: it is then checked at the end of each
-- statement, and a move that swaps two places in one UPDATE does not fail half way. Nulls are
-- distinct, so every favorite that is not pinned (and every other entry) is left free.
ALTER TABLE "library_entries" ADD CONSTRAINT "library_entries_user_favorite_rank_unique" UNIQUE ("user_id", "favorite_rank") DEFERRABLE INITIALLY IMMEDIATE;
