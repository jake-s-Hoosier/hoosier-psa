# 13. CRM and automation (prototype)

Status: prototype, off by default. Decision record: [ADR 0013](adr/0013-automation-engine.md). Plan and
sequencing: project doc "Hoosier PSA expansion roadmap" (2026-12-17). The go-live minimum stays "do what
ConnectWise does for Hoosier today"; this work proceeds beside it and ships dark.

## What exists

| Piece | Where |
|---|---|
| Schema (migration 0029) | `automation.*`, `crm.lifecycle_stage`, `crm.activity`, `crm.timeline`, `crm.segment` |
| Rules (pure, unit tested) | `packages/shared/src/automation.ts` |
| Engine | `apps/api/src/automation/engine.ts` (`processEvents`, `runDueSteps`) |
| API | `/api/v1/automation/*`, `/api/v1/crm/*` (lifecycle, timeline, activities, segments) |
| Permissions | `automation.read`, `automation.manage` (Administrator only by default); CRM routes use `crm.company.read` and `crm.company.write` |
| Tests | `packages/shared/src/automation.test.ts`; `apps/api/src/automation.integration.test.ts` |

## Safety model

1. `automation.setting.capture_events` is false: the database records no events.
2. A new workflow is disabled and in dry-run mode: a run only records what each step would have done.
3. Live mode runs internal actions only (task, note, lifecycle stage, lead score). Email and webhook steps
   are always `blocked` in this version.
4. Engine changes never create events (`app.automation_run`), so there are no loops.
5. Nothing here runs in shadow (read-only), and the engine tick is a manual call until a worker exists.

## Events and what workflows can see

| Event | Payload fields |
|---|---|
| `crm.company.created` | companyId, name, lifecycleStage, leadSource, isLead |
| `crm.company.lifecycle_changed` | companyId, name, lifecycleStage, previousLifecycleStage, leadScore |
| `crm.contact.created` | contactId, companyId, firstName, lastName, title |
| `sales.opportunity.created` | opportunityId, companyId, name, stage, amount, ownerMemberId, source |
| `sales.opportunity.stage_changed` | opportunityId, companyId, name, stage, previousStage, amount, isWon, isLost, ownerMemberId |

Conditions: `eq neq gt gte lt lte in contains exists`, all must pass. Text fields in actions may use
`{{ field }}` placeholders from the payload; nothing else in a template is interpreted.
Actions: `create_task`, `add_note`, `set_lifecycle_stage`, `adjust_lead_score` (internal);
`send_email`, `webhook` (external, blocked). Each action may carry `delayMinutes`; delays accumulate.

## Trying it (development database only)

1. `PUT /api/v1/automation/settings {"captureEvents": true}`
2. `POST /api/v1/automation/workflows` (a workflow starts disabled and in dry-run mode)
3. `POST /api/v1/automation/workflows/:id/test` with a sample payload to see what it would do (writes nothing)
4. Enable it, make a change (move an opportunity's stage), `POST /api/v1/automation/tick`
5. `GET /api/v1/automation/runs` and `/runs/:id` to read the outcome

## Screens (added after the first slice)

- **Automation** (menu): capture switch, "Run the engine now", workflow list and editor (conditions as rows, actions as a
  JSON list with one-click examples, a "show what it would do" test), and the run log with step detail.
- **Segments** (menu): build a filter from the whitelisted fields, see who is in it.
- **Sequences** (menu): define steps and waits, see who is enrolled, stop an enrolment. Enrol a contact from the
  Relationship panel on a company page.
- **Relationship panel** on the company page: lifecycle stage, lead score, one timeline, add a note, call, email, meeting
  or task, mark a task done.

## Sequences (tracks)

Migration 0030. A sequence is an ordered list of steps (task, call, or email draft) with a wait in days before each.
A person enrols a contact by hand; when a step falls due the engine adds it to the company timeline for the owner.
**An email step only ever creates a draft** ("DRAFT (not sent): ..."); nothing here sends mail. A contact who opted
out of marketing gets a note instead of a draft. A contact can be in a sequence once at a time; stopping is by hand for
now (stop-on-reply arrives with the mail layer). Defining sequences needs `automation.manage`; enrolling and stopping
need `crm.company.write`.

## Scheduled worker

`AUTOMATION_WORKER_ENABLED=true` (with `AUTOMATION_INTERVAL_SECONDS`, default 60, minimum 15) runs the engine tick
(plan events, run due steps, hand out due sequence steps) on a timer. Off by default; the API refuses to start with it on in
the read-only shadow or without `DB_WRITE_MODE=read_write`. Workflows still need to be enabled, and are dry-run until
switched live.

## Email campaigns (record-only)

Migration 0031. An email template has a subject and body with merge fields `{{first_name}}`, `{{last_name}}` and
`{{company}}` (anything else is refused when the template is saved). A campaign sends one template to a saved list of
**contacts** (a contact segment). **Prepare** works out who would get it and renders each person's message: contacts who
opted out of marketing, or have no email address, are skipped, and inactive contacts are left out. Preparing again
re-works the list until the campaign is recorded. **Record** goes through a marketing sender. The only sender so far is
record-only: it marks each person recorded and puts "RECORDED (not sent): subject" on their timeline. Nothing is emailed.
The sender is a small interface (`MarketingSender` in `apps/api/src/campaigns/engine.ts`), so the real one (Microsoft Graph
from a separate marketing mailbox, or an email service) can be added without changing campaigns. That choice is still
open. Defining templates and campaigns, preparing and recording need `automation.manage`; reading needs `crm.company.read`.
## Pause all and run limits

Migration 0032. **Pause all** (Automation screen, `PUT /api/v1/automation/settings {"paused": true}`) stops the engine
cold: no events are planned, no steps run and no sequence steps are handed out. Events keep waiting and due steps stay
due, so resuming picks up where it left off. A **daily run limit** on a workflow (`maxRunsPerDay`, blank for none) caps
how many runs it may start in any rolling 24 hours; an event that arrives over the limit is marked processed without a
run and counted as `limited` in the tick result.

## Not built yet (next slices)

- Sequences: stop on reply, send windows and daily caps (needs the mail layer below).
- Forms and landing pages; a real marketing sender (never the operational M365 mailbox); unsubscribe link and bounce handling; campaign results (opens and clicks) once there is a sender.
- Several pipelines; ticket, call (RingCentral) and mail items on the timeline; Apollo and custom-tool connectors.
- Friendlier action editor (the prototype edits actions as a JSON list).
