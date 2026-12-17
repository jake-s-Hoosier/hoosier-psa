# 0013. Automation engine and CRM lifecycle (prototype)

Status: Proposed (prototype, off by default)
Date: 2026-12-17

## Context
The CRM replacing ConnectWise's built-in CRM needs tracks (sequences), campaigns, workflows and lifecycle
tracking, and billing needs dunning and autopay retries. Ticket rules and project alerts need the same
trigger, condition and action machinery. Building one engine for all of them avoids four half-engines.
The prototype must not disturb the go-live path: it is switched off by default and adds no behavior to
existing screens ([ADR 0009](0009-environment-markers-and-write-guards.md) still governs every write).

## Decision
1. **Events in, runs out.** Triggers on `crm.company`, `crm.contact` and `sales.opportunity` call
   `automation.capture()`, which writes a row to `automation.event`. A workflow (trigger event, conditions,
   ordered actions with optional delays) matches events and plans one **run** with one **step** per action
   (`automation.run`, `automation.run_step`). A unique key on (workflow, event) makes replays harmless.
2. **Off by default, three independent switches.** `automation.setting.capture_events` (database records no
   events while false, so imports are unaffected); `workflow.is_enabled` (default false); `workflow.mode`
   (default `dry_run`, which only records what each step would have done).
3. **Internal actions only for now.** Live mode can create a task or note, set a lifecycle stage, and
   change a lead score. `send_email` and `webhook` are accepted and shown in dry runs but are always
   `blocked` by this version. Sending mail and calling webhooks arrive with their own ADRs (marketing
   sender, M365 mailbox use) and need `APP_ENV=production` plus `INTEGRATIONS_ENABLED`.
4. **No loops.** Changes the engine makes carry the session setting `app.automation_run`; the capture
   function ignores them, so automation cannot start automation.
5. **Pure rules, thin database layer.** Matching, template rendering, delay arithmetic and validation
   are pure functions in `packages/shared/src/automation.ts` with unit tests. The engine
   (`apps/api/src/automation/engine.ts`) only loads rows, calls them, and writes results. Each step runs in
   its own savepoint, so one failure is recorded and does not undo the others.
6. **Driven by a tick.** `POST /api/v1/automation/tick` (permission `automation.manage`) plans and runs
   once. A scheduled worker calls the same two functions later, once the worker process exists.
7. **CRM additions ride along.** `crm.lifecycle_stage`, `lifecycle_stage_id` and `lead_score` on companies
   and contacts, `crm.activity` plus the `crm.timeline` view (new activities and opportunity activities
   together), and `crm.segment` (dynamic filter over a whitelist of fields, or static members).

## Consequences
- Nothing happens until someone turns capture on, enables a workflow and (for real effects) sets live mode.
- Existing opportunity activities are not copied; the timeline view reads both tables, so there is one
  place to look without a data migration.
- Pipelines (several stage sets) are deliberately not in this migration: they change `sales.stage` and the
  importer, and belong in a separate, reviewed change.
- Actions and conditions are stored as validated JSON. If the action schema changes, old workflows that
  no longer validate are skipped and counted, never half-run.

## Alternatives considered
- A job-queue library or broker: more moving parts than this volume needs (see docs/02, Background work).
- Hard-coding rules per feature (dunning, sequences, ticket rules): four engines to maintain.
- Capturing events in application code: misses imports and scripts and requires touching every route.
