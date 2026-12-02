import { z } from "zod";

import { cleanLongText, countCharacters } from "../http/form-text";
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
