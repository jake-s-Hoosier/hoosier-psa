import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { syncPermissions } from "./auth/permissions.js";
import { processEvents, runDueSteps } from "./automation/engine.js";

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

suite("automation engine and CRM engagement (integration)", () => {
  const dbName = `hoosier_auto_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let boss: number;
  let tech: number;
  let companyId: number;
  let statusId: number;
  let qualify: number;
  let proposal: number;

  const as = (who: number) => ({ "x-dev-member-id": String(who) });
  const call = (
    method: "GET" | "POST" | "PUT" | "PATCH",
    url: string,
    payload?: unknown,
    who = boss,
  ) => app.inject({ method, url, headers: as(who), payload: payload as object | undefined });
  async function id(sql: string, params: unknown[] = []): Promise<number> {
    const r = await pool.query<{ id: string }>(sql, params);
    return Number(r.rows[0]?.id);
  }
  async function count(sql: string, params: unknown[] = []): Promise<number> {
    const r = await pool.query<{ n: string }>(sql, params);
    return Number(r.rows[0]?.n);
  }
  async function newCompany(identifier: string): Promise<number> {
    return id(
      "INSERT INTO crm.company (identifier, name, status_id) VALUES ($1::text, $1::text, $2) RETURNING id",
      [identifier, statusId],
    );
  }
  async function newOpportunity(
    company: number,
    name: string,
    stage: number,
    owner: number | null = null,
  ) {
    return id(
      `INSERT INTO sales.opportunity (company_id, name, stage_id, expected_amount, owner_member_id)
       VALUES ($1, $2, $3, 25000, $4) RETURNING id`,
      [company, name, stage, owner],
    );
  }

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl as string);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString(), max: 6 });
    await migrateUp(pool);
    await ensureMarker(pool, "test");
    await syncPermissions(pool);
    boss = await id(
      "INSERT INTO iam.member (identifier, first_name, last_name, email) VALUES ('boss','Boss','Person','b@example.com') RETURNING id",
    );
    tech = await id(
      "INSERT INTO iam.member (identifier, first_name, last_name, email) VALUES ('tech','Tech','Person','t@example.com') RETURNING id",
    );
    await pool.query(
      "INSERT INTO iam.member_role (member_id, role_id) SELECT $1, id FROM iam.role WHERE name = 'Administrator'",
      [boss],
    );
    await pool.query(
      "INSERT INTO iam.member_role (member_id, role_id) SELECT $1, id FROM iam.role WHERE name = 'Technician'",
      [tech],
    );
    statusId = await id("SELECT id FROM crm.company_status WHERE name = 'Active'");
    qualify = await id("SELECT id FROM sales.stage WHERE name = 'Qualify'");
    proposal = await id("SELECT id FROM sales.stage WHERE name = 'Proposal sent'");
    companyId = await newCompany("ROCHE");
    app = buildApp({
      pool,
      config: {
        AUTH_MODE: "dev",
        LOG_LEVEL: "silent",
        APP_ENV: "test",
        DB_WRITE_MODE: "read_write",
      },
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin?.end();
  });

  it("records nothing while capture is off (the default)", async () => {
    const status = (await call("GET", "/api/v1/automation/status")).json();
    expect(status.captureEvents).toBe(false);
    const opp = await newOpportunity(companyId, "Quiet deal", qualify);
    await pool.query("UPDATE sales.opportunity SET stage_id = $2 WHERE id = $1", [opp, proposal]);
    await newCompany("QUIET");
    expect(await count("SELECT count(*) AS n FROM automation.event")).toBe(0);
  });

  it("keeps automation away from staff without the permission", async () => {
    expect((await call("GET", "/api/v1/automation/workflows", undefined, tech)).statusCode).toBe(
      403,
    );
    expect(
      (
        await call(
          "POST",
          "/api/v1/automation/workflows",
          {
            name: "x",
            triggerEvent: "crm.contact.created",
            actions: [{ type: "add_note", subject: "x" }],
          },
          tech,
        )
      ).statusCode,
    ).toBe(403);
    expect((await call("POST", "/api/v1/automation/tick", {}, tech)).statusCode).toBe(403);
  });

  it("validates a workflow and shows what it would do without running it", async () => {
    const bad = await call("POST", "/api/v1/automation/workflows", {
      name: "Bad",
      triggerEvent: "crm.contact.created",
      actions: [{ type: "webhook", url: "http://insecure.example" }],
    });
    expect(bad.statusCode).toBe(400);

    const created = await call("POST", "/api/v1/automation/workflows", {
      name: "Proposal follow-up",
      triggerEvent: "sales.opportunity.stage_changed",
      conditions: [
        { field: "stage", op: "eq", value: "Proposal sent" },
        { field: "amount", op: "gte", value: 10000 },
      ],
      actions: [
        {
          type: "create_task",
          subject: "Call about {{ name }}",
          dueInDays: 2,
          assignToOwner: true,
        },
        { type: "adjust_lead_score", delta: 10, delayMinutes: 1440 },
        { type: "set_lifecycle_stage", stage: "Opportunity" },
        { type: "send_email", subject: "Your proposal", body: "Hello" },
      ],
    });
    expect(created.statusCode).toBe(201);
    const wf = created.json();
    expect(wf.isEnabled).toBe(false);
    expect(wf.mode).toBe("dry_run");

    const hit = await call("POST", `/api/v1/automation/workflows/${wf.id}/test`, {
      payload: { stage: "Proposal sent", amount: 25000, name: "Badge readers" },
      eventAt: "2026-12-17T14:00:00Z",
    });
    expect(hit.statusCode).toBe(200);
    const body = hit.json();
    expect(body.matched).toBe(true);
    expect(body.steps[0].description).toBe(
      'Create task "Call about Badge readers" due in 2 day(s)',
    );
    expect(body.steps[1].dueAt).toBe("2026-12-18T14:00:00.000Z");
    expect(body.steps[3].external).toBe(true);

    const miss = await call("POST", `/api/v1/automation/workflows/${wf.id}/test`, {
      payload: { stage: "Qualify", amount: 25000 },
    });
    expect(miss.json().matched).toBe(false);
    expect(miss.json().steps).toEqual([]);
    expect(await count("SELECT count(*) AS n FROM automation.run")).toBe(0);
  });

  it("captures events once switched on, and a dry run changes nothing", async () => {
    expect(
      (await call("PUT", "/api/v1/automation/settings", { captureEvents: true })).statusCode,
    ).toBe(200);
    const wf = (await call("GET", "/api/v1/automation/workflows")).json().items[0];
    expect(
      (await call("PATCH", `/api/v1/automation/workflows/${wf.id}`, { isEnabled: true }))
        .statusCode,
    ).toBe(200);

    const opp = await newOpportunity(companyId, "Badge readers", qualify, boss);
    await pool.query("UPDATE sales.opportunity SET stage_id = $2 WHERE id = $1", [opp, proposal]);
    const events = await pool.query<{ event_type: string; payload: Record<string, unknown> }>(
      "SELECT event_type, payload FROM automation.event ORDER BY id",
    );
    expect(events.rows.map((e) => e.event_type)).toEqual([
      "sales.opportunity.created",
      "sales.opportunity.stage_changed",
    ]);
    expect(events.rows[1]?.payload).toMatchObject({
      stage: "Proposal sent",
      previousStage: "Qualify",
      ownerMemberId: boss,
      isWon: false,
    });

    const tick = (await call("POST", "/api/v1/automation/tick", {})).json();
    expect(tick.planned).toMatchObject({ events: 2, runsCreated: 1 });
    // Only the first step is due now: delays add up, so the three steps after the 24-hour wait all wait with it.
    expect(tick.executed.simulated).toBe(1);
    expect(await count("SELECT count(*) AS n FROM crm.activity")).toBe(0);
    expect(await count("SELECT lead_score AS n FROM crm.company WHERE id = $1", [companyId])).toBe(
      0,
    );

    const runs = (await call("GET", "/api/v1/automation/runs")).json();
    expect(runs.total).toBe(1);
    expect(runs.items[0]).toMatchObject({
      mode: "dry_run",
      status: "pending",
      steps: 4,
      pendingSteps: 3,
    });
  });

  it("does not plan the same event twice", async () => {
    const again = await processEvents(pool);
    expect(again.events).toBe(0);
    await pool.query("UPDATE automation.event SET processed_at = NULL");
    const replay = await processEvents(pool);
    expect(replay.runsCreated).toBe(0);
    expect(await count("SELECT count(*) AS n FROM automation.run")).toBe(1);
  });

  it("runs delayed steps only when they are due", async () => {
    const early = await runDueSteps(pool, { now: new Date(Date.now() + 60 * 60_000) });
    expect(early).toMatchObject({ simulated: 0, done: 0 });
    const later = await runDueSteps(pool, { now: new Date(Date.now() + 25 * 60 * 60_000) });
    expect(later.simulated).toBe(3);
    const run = (await call("GET", "/api/v1/automation/runs/1")).json();
    expect(run.status).toBe("completed");
    expect(run.steps.map((s: { status: string }) => s.status)).toEqual([
      "simulated",
      "simulated",
      "simulated",
      "simulated",
    ]);
  });

  it("in live mode runs internal steps, blocks email, and never triggers itself", async () => {
    const wf = (
      await call("POST", "/api/v1/automation/workflows", {
        name: "Won deal handoff",
        triggerEvent: "sales.opportunity.stage_changed",
        conditions: [{ field: "isWon", op: "eq", value: true }],
        actions: [
          { type: "set_lifecycle_stage", stage: "Customer" },
          { type: "adjust_lead_score", delta: 100 },
          { type: "adjust_lead_score", delta: 60 },
          { type: "create_task", subject: "Welcome {{ name }}", dueInDays: 1, assignToOwner: true },
          { type: "add_note", subject: "Won", body: "Stage was {{ previousStage }} before." },
          { type: "send_email", subject: "Thanks", body: "Thank you" },
        ],
        isEnabled: true,
        mode: "live",
      })
    ).json();

    const customer = await newCompany("WINNER");
    const won = await id("SELECT id FROM sales.stage WHERE name = 'Won'");
    const opp = await newOpportunity(customer, "Camera upgrade", proposal, boss);
    await pool.query("UPDATE sales.opportunity SET stage_id = $2 WHERE id = $1", [opp, won]);
    // The earlier proposal workflow also matches nothing here (stage is Won); only this one runs.
    const tick = (await call("POST", "/api/v1/automation/tick", {})).json();
    expect(tick.planned.runsCreated).toBe(1);
    expect(tick.executed).toMatchObject({ done: 5, blocked: 1, failed: 0 });

    const company = await pool.query<{ lead_score: number; stage: string }>(
      `SELECT c.lead_score, ls.name::text AS stage FROM crm.company c
         JOIN crm.lifecycle_stage ls ON ls.id = c.lifecycle_stage_id WHERE c.id = $1`,
      [customer],
    );
    expect(company.rows[0]).toEqual({ lead_score: 100, stage: "Customer" }); // 100 + 60 is clamped to 100
    const acts = await pool.query<{
      kind: string;
      subject: string;
      origin: string;
      assigned_member_id: string;
    }>(
      "SELECT kind, subject, origin, assigned_member_id FROM crm.activity WHERE company_id = $1 ORDER BY id",
      [customer],
    );
    expect(acts.rows.map((a) => [a.kind, a.subject, a.origin])).toEqual([
      ["task", "Welcome Camera upgrade", "automation"],
      ["note", "Won", "automation"],
    ]);
    expect(Number(acts.rows[0]?.assigned_member_id)).toBe(boss);

    // The lifecycle change the engine made must not have become a new event.
    expect(
      await count(
        "SELECT count(*) AS n FROM automation.event WHERE event_type = 'crm.company.lifecycle_changed' AND company_id = $1",
        [customer],
      ),
    ).toBe(0);

    const run = (await call("GET", `/api/v1/automation/runs?workflowId=${wf.id}`)).json().items[0];
    const detail = (await call("GET", `/api/v1/automation/runs/${run.id}`)).json();
    expect(detail.status).toBe("completed");
    expect(detail.steps[5]).toMatchObject({ actionType: "send_email", status: "blocked" });
  });

  it("one failing step is recorded and does not stop the others", async () => {
    await call("POST", "/api/v1/automation/workflows", {
      name: "Typo stage",
      triggerEvent: "crm.company.created",
      actions: [
        { type: "set_lifecycle_stage", stage: "Nonexistent" },
        { type: "add_note", subject: "Still runs" },
      ],
      isEnabled: true,
      mode: "live",
    });
    const c = await newCompany("NEWCO");
    const tick = (await call("POST", "/api/v1/automation/tick", {})).json();
    expect(tick.executed).toMatchObject({ failed: 1, done: 1 });
    expect(await count("SELECT count(*) AS n FROM crm.activity WHERE company_id = $1", [c])).toBe(
      1,
    );
    const failed = (await call("GET", "/api/v1/automation/runs?status=failed")).json();
    expect(failed.total).toBe(1);
  });

  it("sets lifecycle and lead score, and shows one timeline across CRM and opportunity activity", async () => {
    const lifecycle = await call("GET", "/api/v1/crm/lifecycle-stages");
    const lead = lifecycle.json().items[0];
    expect(lead.name).toBe("Lead");
    const set = await call("PUT", `/api/v1/crm/companies/${companyId}/lifecycle`, {
      lifecycleStageId: lead.id,
      leadScore: 35,
    });
    expect(set.json()).toEqual({
      lifecycleStageId: lead.id,
      lifecycleStage: "Lead",
      leadScore: 35,
    });
    const current = await call("GET", `/api/v1/crm/companies/${companyId}/lifecycle`);
    expect(current.json()).toEqual(set.json());
    expect(
      (
        await call("PUT", `/api/v1/crm/companies/${companyId}/lifecycle`, {
          lifecycleStageId: 9999,
        })
      ).statusCode,
    ).toBe(422);

    const opp = await id("SELECT id FROM sales.opportunity WHERE company_id = $1 LIMIT 1", [
      companyId,
    ]);
    await pool.query(
      "INSERT INTO sales.activity (opportunity_id, kind, subject) VALUES ($1, 'call', 'Site walk call')",
      [opp],
    );
    const made = await call("POST", `/api/v1/crm/companies/${companyId}/activities`, {
      kind: "task",
      subject: "Send the quote",
      dueDate: "2026-12-30",
      assignedMemberId: boss,
    });
    expect(made.statusCode).toBe(201);
    const badDue = await call("POST", `/api/v1/crm/companies/${companyId}/activities`, {
      kind: "note",
      subject: "Note with a due date",
      dueDate: "2026-12-30",
    });
    expect(badDue.statusCode).toBe(400);
    expect(
      (await call("POST", `/api/v1/crm/activities/${made.json().id}/complete`, {})).statusCode,
    ).toBe(200);

    const timeline = (await call("GET", `/api/v1/crm/companies/${companyId}/timeline`)).json()
      .items;
    const subjects = timeline.map((t: { subject: string }) => t.subject);
    expect(subjects).toContain("Send the quote");
    expect(subjects).toContain("Site walk call");
    const task = timeline.find((t: { subject: string }) => t.subject === "Send the quote");
    expect(task).toMatchObject({
      recordSource: "crm",
      kind: "task",
      assigned: "Boss Person",
      dueDate: "2026-12-30",
    });
    expect(task.completedAt).not.toBeNull();
  });

  it("evaluates a dynamic segment from its filter and rejects unknown fields", async () => {
    const lead = (await call("GET", "/api/v1/crm/lifecycle-stages")).json().items[0];
    const hot = await newCompany("HOTLEAD");
    await call("PUT", `/api/v1/crm/companies/${hot}/lifecycle`, {
      lifecycleStageId: lead.id,
      leadScore: 80,
    });
    const seg = await call("POST", "/api/v1/crm/segments", {
      name: "Hot leads",
      entity: "company",
      filter: [
        { field: "lifecycleStage", op: "eq", value: "lead" },
        { field: "leadScore", op: "gte", value: 50 },
      ],
    });
    expect(seg.statusCode).toBe(201);
    const members = (await call("GET", `/api/v1/crm/segments/${seg.json().id}/members`)).json();
    expect(members.total).toBe(1);
    expect(members.items[0]).toMatchObject({ id: hot, label: "HOTLEAD" });

    const bad = await call("POST", "/api/v1/crm/segments", {
      name: "Injection",
      entity: "company",
      filter: [{ field: "name; DROP TABLE crm.company", op: "eq", value: "x" }],
    });
    expect(bad.statusCode).toBe(400);
    expect(await count("SELECT count(*) AS n FROM crm.company")).toBeGreaterThan(3);
  });
});
