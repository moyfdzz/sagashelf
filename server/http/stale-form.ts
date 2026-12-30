/**
 * What a form is told when what it edits was changed elsewhere after the form was drawn (another
 * tab, another device), so nothing was written (SAG-365). The page shows again what the person
 * typed, names the fields where that is not what is saved now, and takes the version of now: a
 * second save is then the person's choice to replace the other change.
 */
type StaleForm<Key extends string, Stored extends Record<Key, unknown>> = {
  /** The version of what is saved now, for the next save of this form. */
  version: string;
  /** The fields that a save of the page would change in what is saved now. */
  differs: Key[];
  /** What the form sent, to draw it again. */
  typed: Pick<Stored, Key>;
};

/**
 * `typed` is what the form sent, already read by its schema; a field it left out is one the form
 * did not change, so it counts as what is saved. `written` is what a save would store, when the
 * rules of the form make it more than what was typed (a finish date filled in by itself): the
 * fields are compared by it, so a form sent twice does not differ from its own first save.
 */
export function staleForm<
  Key extends string,
  Stored extends Record<Key, unknown> & { version: string },
>(
  fields: readonly Key[],
  typed: Partial<Pick<Stored, Key>>,
  stored: Stored,
  written: Partial<Pick<Stored, Key>> = typed,
): StaleForm<Key, Stored> {
  const orStored = (values: Partial<Pick<Stored, Key>>) =>
    Object.fromEntries(
      fields.map((field) => [
        field,
        values[field] === undefined ? stored[field] : values[field],
      ]),
    ) as Pick<Stored, Key>;
  const next = orStored(written);
  return {
    version: stored.version,
    differs: fields.filter((field) => next[field] !== stored[field]),
    typed: orStored(typed),
  };
}
