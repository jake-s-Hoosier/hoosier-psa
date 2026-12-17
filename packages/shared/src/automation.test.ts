import { describe, expect, it } from "vitest";
import {
  clampLeadScore,
  describeStep,
  evaluateCondition,
  evaluateConditions,
  getPath,
  isExternalAction,
  planSteps,
  renderTemplate,
  workflowInputSchema,
} from "./automation.js";

const payload = {
  opportunityId: 7,
  name: "Roche badge readers",
  stage: "Proposal sent",
  previousStage: "Qualify",
  amount: "42000.00",
  isWon: false,
  ownerMemberId: 12,
  company: { name: "Roche" },
};

describe("getPath", () => {
  it("reads nested fields and ignores missing or inherited ones", () => {
    expect(getPath(payload, "company.name")).toBe("Roche");
    expect(getPath(payload, "company.missing")).toBeUndefined();
    expect(getPath(payload, "toString")).toBeUndefined();
    expect(getPath(null, "a")).toBeUndefined();
  });
});

describe("conditions", () => {
  it("compares strings without case or spacing differences", () => {
    expect(
      evaluateCondition({ field: "stage", op: "eq", value: " proposal SENT " }, payload).passed,
    ).toBe(true);
    expect(evaluateCondition({ field: "stage", op: "neq", value: "Won" }, payload).passed).toBe(
      true,
    );
  });

  it("compares numbers, including amounts that arrive as strings", () => {
    expect(evaluateCondition({ field: "amount", op: "gte", value: 40000 }, payload).passed).toBe(
      true,
    );
    expect(evaluateCondition({ field: "amount", op: "gt", value: "42000" }, payload).passed).toBe(
      false,
    );
    expect(evaluateCondition({ field: "amount", op: "lt", value: "abc" }, payload).passed).toBe(
      false,
    );
    expect(evaluateCondition({ field: "missing", op: "gt", value: 1 }, payload).passed).toBe(false);
  });

  it("supports in, contains and exists", () => {
    expect(
      evaluateCondition({ field: "stage", op: "in", value: ["Won", "proposal sent"] }, payload)
        .passed,
    ).toBe(true);
    expect(evaluateCondition({ field: "stage", op: "in", value: "Won" }, payload).passed).toBe(
      false,
    );
    expect(
      evaluateCondition({ field: "name", op: "contains", value: "badge" }, payload).passed,
    ).toBe(true);
    expect(evaluateCondition({ field: "name", op: "contains", value: "" }, payload).passed).toBe(
      false,
    );
    expect(evaluateCondition({ field: "ownerMemberId", op: "exists" }, payload).passed).toBe(true);
    expect(evaluateCondition({ field: "lostReason", op: "exists" }, payload).passed).toBe(false);
  });

  it("requires every condition, and no conditions matches everything", () => {
    const ok = evaluateConditions(
      [
        { field: "stage", op: "eq", value: "Proposal sent" },
        { field: "amount", op: "gte", value: 10000 },
      ],
      payload,
    );
    expect(ok.matched).toBe(true);
    const no = evaluateConditions(
      [
        { field: "stage", op: "eq", value: "Proposal sent" },
        { field: "isWon", op: "eq", value: true },
      ],
      payload,
    );
    expect(no.matched).toBe(false);
    expect(no.results.map((r) => r.passed)).toEqual([true, false]);
    expect(evaluateConditions([], payload).matched).toBe(true);
  });
});

describe("renderTemplate", () => {
  it("fills known fields, blanks unknown ones and runs no code", () => {
    expect(renderTemplate("Follow up on {{ name }} ({{stage}})", payload)).toBe(
      "Follow up on Roche badge readers (Proposal sent)",
    );
    expect(renderTemplate("Hi {{ nobody }}!", payload)).toBe("Hi !");
    expect(renderTemplate("{{ constructor }} {{ 1+1 }}", payload)).toBe(" {{ 1+1 }}");
  });
});

describe("planSteps", () => {
  const eventAt = new Date("2026-12-17T14:00:00Z");

  it("adds delays up so later steps wait for earlier ones", () => {
    const steps = planSteps(
      [
        { type: "add_note", subject: "Started on {{ name }}" },
        { type: "create_task", subject: "Call about {{ name }}", dueInDays: 2, delayMinutes: 1440 },
        { type: "adjust_lead_score", delta: 5, delayMinutes: 60 },
      ],
      payload,
      eventAt,
    );
    expect(steps.map((s) => s.stepIndex)).toEqual([0, 1, 2]);
    expect(steps[0]?.dueAt.toISOString()).toBe("2026-12-17T14:00:00.000Z");
    expect(steps[1]?.dueAt.toISOString()).toBe("2026-12-18T14:00:00.000Z");
    expect(steps[2]?.dueAt.toISOString()).toBe("2026-12-18T15:00:00.000Z");
    expect(steps[0]?.params.subject).toBe("Started on Roche badge readers");
    expect(steps[1]?.params).not.toHaveProperty("delayMinutes");
  });
});

describe("describeStep and external actions", () => {
  it("describes steps and flags the ones that would leave the system", () => {
    expect(describeStep({ actionType: "adjust_lead_score", params: { delta: -5 } })).toBe(
      "Change lead score by -5",
    );
    expect(isExternalAction("send_email")).toBe(true);
    expect(isExternalAction("webhook")).toBe(true);
    expect(isExternalAction("create_task")).toBe(false);
  });
});

describe("workflowInputSchema", () => {
  const base = {
    name: "Proposal follow-up",
    triggerEvent: "sales.opportunity.stage_changed",
    actions: [{ type: "create_task", subject: "Call them" }],
  };

  it("defaults to disabled and dry run", () => {
    const w = workflowInputSchema.parse(base);
    expect(w.isEnabled).toBe(false);
    expect(w.mode).toBe("dry_run");
    expect(w.conditions).toEqual([]);
  });

  it("rejects unknown events, empty actions, bad fields and insecure webhooks", () => {
    expect(workflowInputSchema.safeParse({ ...base, triggerEvent: "nope" }).success).toBe(false);
    expect(workflowInputSchema.safeParse({ ...base, actions: [] }).success).toBe(false);
    expect(
      workflowInputSchema.safeParse({ ...base, conditions: [{ field: "a b", op: "eq", value: 1 }] })
        .success,
    ).toBe(false);
    expect(
      workflowInputSchema.safeParse({
        ...base,
        actions: [{ type: "webhook", url: "http://x.example" }],
      }).success,
    ).toBe(false);
  });
});

describe("clampLeadScore", () => {
  it("keeps scores between 0 and 100", () => {
    expect(clampLeadScore(-4)).toBe(0);
    expect(clampLeadScore(130)).toBe(100);
    expect(clampLeadScore(41.9)).toBe(41);
  });
});
