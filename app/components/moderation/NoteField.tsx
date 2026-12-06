import { useTranslation } from "react-i18next";

import { inputClass } from "~/lib/ui";

/** A note the server refused, and the action of the form that sent it (SAG-326). */
export type NoteRefusal = {
  intent: "warn_person" | "suspend_person" | "ban_person";
  note: string;
};

/** The limit of the note, and the refusal of the last action if it was about a note. */
export type NoteState = { max: number; refused: NoteRefusal | null };

/**
 * The internal note of an action on a person. It has no `maxLength`, since the browser counts an
 * emoji as two and would stop a note at half its limit (SAG-326): the server counts, and a refused
 * note comes back in the form that sent it, marked and linked to the message under it.
 */
export function NoteField({
  id,
  intent,
  note,
  form,
  className = inputClass,
}: {
  id: string;
  /** The action of the form the field belongs to: the refusal shows only there. */
  intent: NoteRefusal["intent"];
  note: NoteState;
  /** The form the field is sent with, when it is not inside it (the dialog). */
  form?: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const refused = note.refused?.intent === intent ? note.refused : null;
  const errorId = `${id}-error`;
  return (
    <label className="block">
      <span className="text-sm font-semibold">
        {t("admin.moderation.person.note")}
      </span>
      <input
        id={id}
        form={form}
        name="note"
        defaultValue={refused?.note ?? ""}
        aria-invalid={refused ? true : undefined}
        aria-describedby={refused ? errorId : undefined}
        className={className}
      />
      {refused ? (
        <span
          id={errorId}
          role="alert"
          className="text-danger-text mt-1 block text-sm font-semibold"
        >
          {t("admin.moderation.person.noteError", { max: note.max })}
        </span>
      ) : null}
    </label>
  );
}
