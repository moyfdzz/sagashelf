import { z } from "zod";

import { cleanLongText, countCharacters } from "../http/form-text";
import {
  contactKinds,
  contactTrapField,
  maxContactBody,
  maxReplyEmail,
} from "./contact-values";

// The schema of the contact form, for the action only: the values the page draws are in
// `contact-values.ts`, without Zod, so the page does not carry it (SAG-314).

/**
 * The form of the contact page. The kind is one of the three, the text has 1 to 2000 characters
 * after trimming, and the address is optional and must look like one. The trap field is read by the
 * route, which answers as if the message was sent when it is not empty. A field that is not here
 * is refused, so a form cannot carry anything else.
 */
export const contactFormSchema = z.strictObject({
  kind: z.enum(contactKinds),
  body: z
    .string()
    .transform(cleanLongText)
    .refine((text) => text !== "" && countCharacters(text) <= maxContactBody),
  replyEmail: z
    .string()
    .trim()
    .max(maxReplyEmail)
    .optional()
    .transform((value) => value || null)
    .refine((value) => value === null || z.email().safeParse(value).success),
  [contactTrapField]: z.string().max(500).optional(),
});

/** Why a form was refused, as the page says it: the text, the address, or anything else. */
export type ContactFormError =
  "body_invalid" | "email_invalid" | "invalid_request";

export function contactFormError(error: z.ZodError): ContactFormError {
  const fields = new Set(error.issues.map((issue) => issue.path[0]));
  if (fields.has("body")) return "body_invalid";
  if (fields.has("replyEmail")) return "email_invalid";
  return "invalid_request";
}
