/**
 * The sequence engine (docs/13-crm-and-automation.md).
 *
 * runDueEnrollments hands each active enrolment its next step when the step falls due:
 *   task / call   an open task on the company timeline for the owner
 *   email_draft   an email DRAFT on the timeline for someone to review and send; nothing is sent from here,
 *                 and a contact who opted out of marketing gets a note instead of a draft
 * then moves the enrolment to the next step, or completes it after the last one.
 */
import { withActor } from "@hoosier/db";
import type pg from "pg";
import { isPaused } from "./engine.js";

export interface SequenceTick {
  handed: number;
  drafts: number;
  skippedOptOut: number;
  completed: number;
}

interface DueRow {
  id: string;
  sequence_id: string;
  contact_id: string;
  company_id: string;
  assigned_member_id: string | null;
  next_step_index: number;
  opt_out: boolean;
}

interface StepRow {
  step_index: number;
  kind: "task" | "call" | "email_draft";
  delay_days: number;
  subject: string;
  body: string | null;
}

export async function runDueEnrollments(
  pool: pg.Pool,
  opts: { now?: Date; limit?: number } = {},
): Promise<SequenceTick> {
  const now = opts.now ?? new Date();
  const tally: SequenceTick = { handed: 0, drafts: 0, skippedOptOut: 0, completed: 0 };
  if (await isPaused(pool)) return tally;
  await withActor(pool, null, async (client) => {
    const due = await client.query<DueRow>(
      `SELECT e.id, e.sequence_id, e.contact_id, e.company_id, e.assigned_member_id, e.next_step_index,
              c.is_marketing_opt_out AS opt_out
         FROM crm.sequence_enrollment e
         JOIN crm.contact c ON c.id = e.contact_id
         JOIN crm.sequence s ON s.id = e.sequence_id AND s.is_active
        WHERE e.status = 'active' AND e.next_due_at <= $1
        ORDER BY e.next_due_at, e.id
        LIMIT $2
        FOR UPDATE OF e SKIP LOCKED`,
      [now, opts.limit ?? 100],
    );
    for (const e of due.rows) {
      const steps = await client.query<StepRow>(
        `SELECT step_index, kind, delay_days, subject, body
           FROM crm.sequence_step WHERE sequence_id = $1 AND step_index >= $2
          ORDER BY step_index LIMIT 2`,
        [e.sequence_id, e.next_step_index],
      );
      const step = steps.rows[0];
      const next = steps.rows[1];
      if (!step) {
        await client.query(
          "UPDATE crm.sequence_enrollment SET status = 'completed', next_due_at = NULL, ended_at = $2 WHERE id = $1",
          [e.id, now],
        );
        tally.completed += 1;
        continue;
      }
      const isEmail = step.kind === "email_draft";
      if (isEmail && e.opt_out) {
        await client.query(
          `INSERT INTO crm.activity (company_id, contact_id, kind, subject, body, origin, sequence_enrollment_id, occurred_at)
           VALUES ($1, $2, 'note', $3, $4, 'automation', $5, $6)`,
          [
            e.company_id,
            e.contact_id,
            `Skipped email step: ${step.subject}`,
            "This contact opted out of marketing email, so no draft was made.",
            e.id,
            now,
          ],
        );
        tally.skippedOptOut += 1;
      } else {
        await client.query(
          `INSERT INTO crm.activity
             (company_id, contact_id, kind, direction, subject, body, due_date, assigned_member_id, origin,
              sequence_enrollment_id, occurred_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'automation', $9, $10)`,
          [
            e.company_id,
            e.contact_id,
            isEmail ? "email" : "task",
            isEmail ? "outbound" : null,
            isEmail
              ? `DRAFT (not sent): ${step.subject}`
              : step.kind === "call"
                ? `Call: ${step.subject}`
                : step.subject,
            step.body,
            isEmail ? null : now.toISOString().slice(0, 10),
            e.assigned_member_id,
            e.id,
            now,
          ],
        );
        tally.handed += 1;
        if (isEmail) tally.drafts += 1;
      }
      if (next) {
        await client.query(
          `UPDATE crm.sequence_enrollment
              SET next_step_index = $2, next_due_at = $3::timestamptz + make_interval(days => $4)
            WHERE id = $1`,
          [e.id, next.step_index, now, next.delay_days],
        );
      } else {
        await client.query(
          "UPDATE crm.sequence_enrollment SET status = 'completed', next_due_at = NULL, ended_at = $2 WHERE id = $1",
          [e.id, now],
        );
        tally.completed += 1;
      }
    }
  });
  return tally;
}
