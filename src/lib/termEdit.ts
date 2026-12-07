/**
 * Term editing: the creator can correct any term the ledger recorded —
 * fix a wrong fee, mark something agreed the chat check could not prove.
 * The edit is validated in code before it reaches the database.
 */

import { z } from "zod";

export const TermEditSchema = z
  .object({
    kind: z.enum(["deliverable", "fee", "deadline", "revisions", "usage_rights", "payment_date", "other"]).optional(),
    description: z.string().min(1).max(500).optional(),
    status: z.enum(["proposed", "agreed", "rejected", "unclear"]).optional(),
    amount: z.number().nonnegative().nullable().optional(),
  })
  .strict()
  .refine((edit) => Object.keys(edit).length > 0, { message: "at least one field is required" });

export type TermEdit = z.infer<typeof TermEditSchema>;

const TermIdSchema = z.string().uuid();

/** A termId must be a UUID: anything else would make Postgres error on the update. */
export function isTermId(termId: string): boolean {
  return TermIdSchema.safeParse(termId).success;
}

/** Parse and validate a PATCH body. Returns the patch, or an error message for the client. */
export function parseTermEdit(body: unknown): { ok: true; patch: TermEdit } | { ok: false; error: string } {
  const parsed = TermEditSchema.safeParse(body);
  if (parsed.success) return { ok: true, patch: parsed.data };
  // validator wording stays in the code: the issue a creator can actually fix
  // gets a plain sentence, everything else keeps zod's message
  const issue = parsed.error.issues[0];
  if (issue?.path[0] === "amount") return { ok: false, error: "Amount must be a number, 0 or more." };
  if (issue?.path[0] === "description") return { ok: false, error: "Write what was agreed." };
  return { ok: false, error: issue?.message ?? "invalid term edit" };
}

/** The row update for Supabase, with the column names from supabase/schema.sql. */
export function toTermUpdate(patch: TermEdit): Record<string, string | number | null> {
  const update: Record<string, string | number | null> = { updated_by: "creator", updated_at: new Date().toISOString() };
  if (patch.kind !== undefined) update.kind = patch.kind;
  if (patch.description !== undefined) update.description = patch.description;
  if (patch.status !== undefined) update.status = patch.status;
  if (patch.amount !== undefined) update.amount = patch.amount;
  return update;
}
