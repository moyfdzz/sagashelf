import { z } from "zod";

import {
  cleanLongText,
  countCharacters,
  withNewLines,
} from "../http/form-text";
import {
  maxReportDetails,
  profileReportKinds,
  reasonNeedsDetails,
  reasonsOf,
  type ReportKind,
  type ReportReason,
} from "./report-values";

// The schemas of the report forms, for the actions only: the kinds, the reasons and the notices
// are in `report-values.ts`, without Zod, so the pages do not carry it (SAG-314).

const details = z
  .string()
  .transform(cleanLongText)
  .refine((text) => countCharacters(text) <= maxReportDetails)
  .optional();

/**
 * The form of a report, for the kinds a page offers: a profile sends its kind, a review page sends
 * `review`. The reason must be one of the kind, and some reasons need the details.
 */
const reportForm = <Kinds extends readonly [ReportKind, ...ReportKind[]]>(
  kinds: Kinds,
) =>
  z
    .discriminatedUnion("intent", [
      z.strictObject({
        intent: z.literal("report"),
        kind: z.enum(kinds),
        reason: z.string(),
        details,
      }),
      z.strictObject({ intent: z.literal("cancel"), id: z.uuid() }),
    ])
    .superRefine((form, context) => {
      if (form.intent !== "report") return;
      if (!reasonsOf(form.kind).includes(form.reason as ReportReason)) {
        context.addIssue({ code: "custom", message: "invalid_reason" });
      } else if (reasonNeedsDetails(form.reason) && !form.details) {
        context.addIssue({ code: "custom", message: "details_required" });
      }
    });

export const reportFormSchema = reportForm(profileReportKinds);
export const reviewReportFormSchema = reportForm(["review"] as const);

/** Why a report form was refused, for the message of the page and the field it marks. */
type ReportFormError =
  "details_required" | "details_too_long" | "invalid_request";

/**
 * The answer to a report form the schema refused: why, and what was chosen and typed, so a mistake
 * does not cost the details (SAG-320). The details come back whole, even over the limit: the field
 * has no `maxLength` (an emoji is two units for the browser), and its counter shows the excess.
 */
export function reportRefusal(
  error: z.ZodError,
  fields: Record<string, FormDataEntryValue>,
): {
  error: ReportFormError;
  values: { reason: string; details: string };
} {
  const reason = typeof fields.reason === "string" ? fields.reason : "";
  const details = typeof fields.details === "string" ? fields.details : "";
  const failed = (test: (issue: z.core.$ZodIssue) => boolean) =>
    error.issues.some(test);
  return {
    // The missing details first: that rule must win even if it ever points at the field.
    error: failed((issue) => issue.message === "details_required")
      ? "details_required"
      : failed((issue) => issue.path[0] === "details")
        ? "details_too_long"
        : "invalid_request",
    values: { reason, details: withNewLines(details) },
  };
}
