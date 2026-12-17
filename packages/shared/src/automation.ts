/**
 * Automation engine rules (docs/13-crm-and-automation.md, ADR 0013).
 *
 * Everything here is pure: no database, no clock, no network. The API decides what to load and when to
 * run; these functions decide whether a workflow applies to an event, what its steps are, and when they
 * are due. That keeps the rules fast to test and the engine's behavior easy to reason about.
 */
import { z } from "zod";

/** Events a workflow can start from. The database captures them (migration 0029) only while capture is switched on. */
export const AUTOMATION_EVENT_TYPES = {
  "crm.company.created": "A company was added",
  "crm.company.lifecycle_changed": "A company moved to a new lifecycle stage",
  "crm.contact.created": "A contact was added",
  "sales.opportunity.created": "An opportunity was created",
  "sales.opportunity.stage_changed": "An opportunity moved to a new stage",
} as const;

export type AutomationEventType = keyof typeof AUTOMATION_EVENT_TYPES;
export const automationEventTypes = Object.keys(AUTOMATION_EVENT_TYPES) as [
  AutomationEventType,
  ...AutomationEventType[],
];

/** Fields each event's payload carries, for the workflow editor and for sample tests. */
export const AUTOMATION_EVENT_FIELDS: Record<AutomationEventType, readonly string[]> = {
  "crm.company.created": ["companyId", "name", "lifecycleStage", "leadSource", "isLead"],
  "crm.company.lifecycle_changed": [
    "companyId",
    "name",
    "lifecycleStage",
    "previousLifecycleStage",
    "leadScore",
  ],
  "crm.contact.created": ["contactId", "companyId", "firstName", "lastName", "title"],
  "sales.opportunity.created": [
    "opportunityId",
    "companyId",
    "name",
    "stage",
    "amount",
    "ownerMemberId",
    "source",
  ],
  "sales.opportunity.stage_changed": [
    "opportunityId",
    "companyId",
    "name",
    "stage",
    "previousStage",
    "amount",
    "isWon",
    "isLost",
    "ownerMemberId",
  ],
};

// --- conditions -------------------------------------------------------------------------------------

export const conditionOps = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "contains",
  "exists",
] as const;
export type ConditionOp = (typeof conditionOps)[number];

const fieldPath = z
  .string()
  .max(100)
  .regex(/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$/, "Use a field name such as stage");

export const conditionSchema = z.object({
  field: fieldPath,
  op: z.enum(conditionOps),
  value: z.unknown().optional(),
});
export type Condition = z.infer<typeof conditionSchema>;

// --- actions ----------------------------------------------------------------------------------------

const delay = z.number().int().min(0).max(525_600).optional(); // up to a year, in minutes

const createTask = z.object({
  type: z.literal("create_task"),
  delayMinutes: delay,
  subject: z.string().trim().min(1).max(300),
  body: z.string().max(4000).optional(),
  dueInDays: z.number().int().min(0).max(365).optional(),
  /** Give the task to the owner named on the event (for example the opportunity owner). */
  assignToOwner: z.boolean().optional(),
  assignToMemberId: z.number().int().positive().optional(),
});
const addNote = z.object({
  type: z.literal("add_note"),
  delayMinutes: delay,
  subject: z.string().trim().min(1).max(300),
  body: z.string().max(4000).optional(),
});
const setLifecycleStage = z.object({
  type: z.literal("set_lifecycle_stage"),
  delayMinutes: delay,
  stage: z.string().trim().min(1).max(100),
});
const adjustLeadScore = z.object({
  type: z.literal("adjust_lead_score"),
  delayMinutes: delay,
  delta: z.number().int().min(-100).max(100),
});
/** External actions: recorded as simulated or blocked in this prototype; nothing leaves the system. */
const sendEmail = z.object({
  type: z.literal("send_email"),
  delayMinutes: delay,
  subject: z.string().trim().min(1).max(300),
  body: z.string().trim().min(1).max(10_000),
  to: z.enum(["contact", "owner"]).default("contact"),
});
const webhook = z.object({
  type: z.literal("webhook"),
  delayMinutes: delay,
  url: z
    .string()
    .url()
    .regex(/^https:\/\//i, "Webhooks must use https"),
});

export const actionSchema = z.discriminatedUnion("type", [
  createTask,
  addNote,
  setLifecycleStage,
  adjustLeadScore,
  sendEmail,
  webhook,
]);
export type AutomationAction = z.infer<typeof actionSchema>;
export type AutomationActionType = AutomationAction["type"];

export const EXTERNAL_ACTIONS: ReadonlySet<AutomationActionType> = new Set([
  "send_email",
  "webhook",
]);
export const isExternalAction = (type: AutomationActionType): boolean => EXTERNAL_ACTIONS.has(type);

export const automationModes = ["dry_run", "live"] as const;
export type AutomationMode = (typeof automationModes)[number];

export const workflowInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).nullish(),
  triggerEvent: z.enum(automationEventTypes),
  conditions: z.array(conditionSchema).max(20).default([]),
  actions: z.array(actionSchema).min(1).max(20),
  isEnabled: z.boolean().default(false),
  mode: z.enum(automationModes).default("dry_run"),
  /** Most runs this workflow may start in any rolling 24 hours; empty means no limit. */
  maxRunsPerDay: z.number().int().min(1).max(100000).nullish(),
});
export type WorkflowInput = z.infer<typeof workflowInputSchema>;

export const workflowUpdateSchema = workflowInputSchema.partial();

// --- evaluation -------------------------------------------------------------------------------------

/** Reads payload.a.b safely; never evaluates anything. */
export function getPath(source: unknown, path: string): unknown {
  let cur: unknown = source;
  for (const part of path.split(".")) {
    if (cur === null || typeof cur !== "object" || !Object.hasOwn(cur, part)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function normalize(v: unknown): string | number | boolean | null | undefined {
  if (v === null || v === undefined) return v;
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") return v.trim().toLowerCase();
  return JSON.stringify(v);
}

function asNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "") {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export interface ConditionResult {
  field: string;
  op: ConditionOp;
  expected: unknown;
  actual: unknown;
  passed: boolean;
}

export function evaluateCondition(c: Condition, payload: unknown): ConditionResult {
  const actual = getPath(payload, c.field);
  const expected = c.value;
  let passed = false;
  switch (c.op) {
    case "exists":
      passed = actual !== undefined && actual !== null && actual !== "";
      break;
    case "eq":
      passed = normalize(actual) === normalize(expected);
      break;
    case "neq":
      passed = normalize(actual) !== normalize(expected);
      break;
    case "gt":
    case "gte":
    case "lt":
    case "lte": {
      const a = asNumber(actual);
      const e = asNumber(expected);
      if (a !== null && e !== null) {
        passed = c.op === "gt" ? a > e : c.op === "gte" ? a >= e : c.op === "lt" ? a < e : a <= e;
      }
      break;
    }
    case "in":
      passed =
        Array.isArray(expected) &&
        expected.some((x) => normalize(x) === normalize(actual) && actual !== undefined);
      break;
    case "contains":
      passed =
        typeof actual === "string" &&
        typeof expected === "string" &&
        expected.trim() !== "" &&
        actual.toLowerCase().includes(expected.trim().toLowerCase());
      break;
  }
  return { field: c.field, op: c.op, expected, actual, passed };
}

/** All conditions must pass; no conditions means the workflow applies to every event of its type. */
export function evaluateConditions(
  conditions: readonly Condition[],
  payload: unknown,
): { matched: boolean; results: ConditionResult[] } {
  const results = conditions.map((c) => evaluateCondition(c, payload));
  return { matched: results.every((r) => r.passed), results };
}

/** Replaces {{ field.path }} with the payload value; unknown fields become empty. Nothing else is interpreted. */
export function renderTemplate(text: string, payload: unknown): string {
  return text.replace(/\{\{\s*([A-Za-z][A-Za-z0-9_.]*)\s*\}\}/g, (_m, path: string) => {
    const v = getPath(payload, path);
    if (v === undefined || v === null) return "";
    return typeof v === "object" ? JSON.stringify(v) : String(v);
  });
}

// --- planning ---------------------------------------------------------------------------------------

export interface PlannedStep {
  stepIndex: number;
  actionType: AutomationActionType;
  /** The action as configured, with its templates already rendered against the event. */
  params: Record<string, unknown>;
  dueAt: Date;
}

const TEMPLATED = new Set(["subject", "body"]);

/**
 * Turns a workflow's actions into steps. Delays add up: an action with delayMinutes 60 after one with 1440
 * is due 1,500 minutes after the event.
 */
export function planSteps(
  actions: readonly AutomationAction[],
  payload: unknown,
  eventAt: Date,
): PlannedStep[] {
  let cumulative = 0;
  return actions.map((action, stepIndex) => {
    cumulative += action.delayMinutes ?? 0;
    const {
      type,
      delayMinutes: _delay,
      ...rest
    } = action as AutomationAction & {
      delayMinutes?: number | undefined;
    };
    const params: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rest)) {
      params[k] = TEMPLATED.has(k) && typeof v === "string" ? renderTemplate(v, payload) : v;
    }
    return {
      stepIndex,
      actionType: type,
      params,
      dueAt: new Date(eventAt.getTime() + cumulative * 60_000),
    };
  });
}

/** A one-line, human description of a step, used for dry-run results and the run log. */
export function describeStep(step: Pick<PlannedStep, "actionType" | "params">): string {
  const p = step.params;
  switch (step.actionType) {
    case "create_task":
      return `Create task "${String(p.subject)}"${
        typeof p.dueInDays === "number" ? ` due in ${p.dueInDays} day(s)` : ""
      }`;
    case "add_note":
      return `Add note "${String(p.subject)}"`;
    case "set_lifecycle_stage":
      return `Move the company to lifecycle stage "${String(p.stage)}"`;
    case "adjust_lead_score":
      return `Change lead score by ${Number(p.delta) >= 0 ? "+" : ""}${String(p.delta)}`;
    case "send_email":
      return `Email the ${String(p.to ?? "contact")}: "${String(p.subject)}"`;
    case "webhook":
      return `Call webhook ${String(p.url)}`;
  }
}

export function clampLeadScore(score: number): number {
  return Math.max(0, Math.min(100, Math.trunc(score)));
}
