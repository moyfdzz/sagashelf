// The limits match the `users` table (bio <= 500 characters, username 3 to 30, two languages).
export const displayNameMaxLength = 50;
export const bioMaxLength = 500;
export const usernameMinLength = 3;
export const usernameMaxLength = 30;

/**
 * Whether a path segment has the shape of a username: a length the rules allow and no space or
 * character that would break a path. The database decides if the name exists; this only keeps a
 * path that cannot be one from reaching it (SAG-119, one copy for every page of a profile).
 */
export const usernameShape = /^[^\s/?#%\\]{3,30}$/;

/**
 * The start of the username an erased account is given (`eraseAccount`): `deleted-` and the end
 * of its id. Nobody may sign up with it, or they would look like an erased account, and a name
 * that matched the end of another person's id would make that person's erasure fail on the unique
 * username (SAG-231). The page's own form already refuses the hyphen; Clerk takes it.
 */
export const erasedUsernamePrefix = "deleted-";
