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

## Not built yet (next slices)

- Screens: Automation list/editor/run log; lifecycle, score and timeline on the company page; segments.
- Sequences ("tracks") with stop-on-reply, send windows and daily caps; needs the mail layer below.
- Campaigns, forms and landing pages; marketing email through a separate sender (never the M365 mailbox).
- Several pipelines; ticket, call (RingCentral) and mail items on the timeline; Apollo and custom-tool connectors.
- A scheduled worker calling the tick; per-workflow run limits and an admin "pause all".
