import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { syncPermissions } from "./auth/permissions.js";
import { reschedule, wouldLoop } from "./routes/project-plan.js";

describe("project plan scheduling", () => {
  it("pushes a task after the one it waits on, keeping its length", () => {
    const moved = reschedule(
      [
        { id: 1, startDate: "2026-01-05", endDate: "2026-01-09" },
        { id: 2, startDate: "2026-01-06", endDate: "2026-01-08" },
        { id: 3, startDate: "2026-01-01", endDate: "2026-01-02" },
      ],
      [
        { taskId: 2, dependsOnTaskId: 1, lagDays: 0 },
        { taskId: 3, dependsOnTaskId: 2, lagDays: 2 },
      ],
    );
    expect(moved).toEqual([
      { id: 2, startDate: "2026-01-10", endDate: "2026-01-12" },
      { id: 3, startDate: "2026-01-15", endDate: "2026-01-16" },
    ]);
  });

  it("never pulls a task earlier", () => {
    const moved = reschedule(
      [
        { id: 1, startDate: "2026-01-01", endDate: "2026-01-02" },
        { id: 2, startDate: "2026-02-01", endDate: "2026-02-03" },
      ],
      [{ taskId: 2, dependsOnTaskId: 1, lagDays: 0 }],
    );
    expect(moved).toEqual([]);
  });

  it("spots a circle", () => {
    const deps = [
      { taskId: 2, dependsOnTaskId: 1, lagDays: 0 },
      { taskId: 3, dependsOnTaskId: 2, lagDays: 0 },
    ];
    expect(wouldLoop(deps, 1, 3)).toBe(true);
    expect(wouldLoop(deps, 3, 1)).toBe(false);
  });
});

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

suite("project plan (integration)", () => {
  const dbName = `hoosier_plan_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let boss: number;
  let tech: number;
  let projectId: number;
  let otherProjectId: number;
  let phaseId: number;
  let otherPhaseId: number;

  const as = (who: number) => ({ "x-dev-member-id": String(who) });
  const call = (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    payload?: unknown,
    who = boss,
  ) => app.inject({ method, url, headers: as(who), payload: payload as object | undefined });
  async function id(sql: string, params: unknown[] = []): Promise<number> {
    const r = await pool.query<{ id: string }>(sql, params);
    return Number(r.rows[0]?.id);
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
    const statusId = await id("SELECT id FROM crm.company_status WHERE name = 'Active'");
    const companyId = await id(
      "INSERT INTO crm.company (identifier, name, status_id) VALUES ($1::text, $2::text, $3) RETURNING id",
      ["PLANCO", "Plan Co", statusId],
    );
    projectId = await id(
      "INSERT INTO project.project (company_id, name) VALUES ($1, 'Plan project') RETURNING id",
      [companyId],
    );
    otherProjectId = await id(
      "INSERT INTO project.project (company_id, name) VALUES ($1, 'Other project') RETURNING id",
      [companyId],
    );
    phaseId = await id(
      "INSERT INTO project.phase (project_id, name) VALUES ($1, 'Rough-in') RETURNING id",
      [projectId],
    );
    otherPhaseId = await id(
      "INSERT INTO project.phase (project_id, name) VALUES ($1, 'Elsewhere') RETURNING id",
      [otherProjectId],
    );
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
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin?.end();
  });

  const base = () => `/api/v1/projects/${projectId}`;
  const ids: number[] = [];

  it("refuses tasks while planning is off", async () => {
    const r = await call("POST", `${base()}/tasks`, { name: "Too early" });
    expect(r.statusCode).toBe(409);
  });

  it("needs a methodology to turn planning on", async () => {
    const bad = await call("PUT", `${base()}/plan/settings`, { planEnabled: true });
    expect(bad.statusCode).toBe(400);
    const ok = await call("PUT", `${base()}/plan/settings`, {
      planEnabled: true,
      methodology: "pmi",
      pmiTools: true,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ planEnabled: true, methodology: "pmi", pmiTools: true });
  });

  it("creates tasks and checks the phase belongs to the project", async () => {
    const a = await call("POST", `${base()}/tasks`, {
      name: "Pull cable",
      phaseId,
      startDate: "2026-03-02",
      endDate: "2026-03-06",
    });
    expect(a.statusCode).toBe(201);
    ids.push(a.json().id);
    const b = await call("POST", `${base()}/tasks`, {
      name: "Terminate and test",
      startDate: "2026-03-04",
      endDate: "2026-03-05",
    });
    ids.push(b.json().id);
    const c = await call("POST", `${base()}/tasks`, {
      name: "Go live",
      isMilestone: true,
      startDate: "2026-03-05",
    });
    ids.push(c.json().id);
    expect(c.json().endDate).toBe("2026-03-05");
    const wrong = await call("POST", `${base()}/tasks`, {
      name: "Wrong phase",
      phaseId: otherPhaseId,
    });
    expect(wrong.statusCode).toBe(400);
    const backwards = await call("POST", `${base()}/tasks`, {
      name: "Backwards",
      startDate: "2026-03-05",
      endDate: "2026-03-01",
    });
    expect(backwards.statusCode).toBe(400);
  });

  it("adds dependencies, blocks circles and reschedules", async () => {
    const [a, b, c] = ids as [number, number, number];
    const d1 = await call("POST", `${base()}/dependencies`, { taskId: b, dependsOnTaskId: a });
    expect(d1.statusCode).toBe(201);
    const d2 = await call("POST", `${base()}/dependencies`, {
      taskId: c,
      dependsOnTaskId: b,
      lagDays: 1,
    });
    expect(d2.statusCode).toBe(201);
    const dup = await call("POST", `${base()}/dependencies`, { taskId: b, dependsOnTaskId: a });
    expect(dup.statusCode).toBe(409);
    const circle = await call("POST", `${base()}/dependencies`, { taskId: a, dependsOnTaskId: c });
    expect(circle.statusCode).toBe(409);
    const re = await call("POST", `${base()}/plan/reschedule`, {});
    expect(re.statusCode).toBe(200);
    const body = re.json() as {
      moved: number;
      tasks: { id: number; startDate: string; endDate: string }[];
    };
    expect(body.moved).toBe(2);
    const byId = new Map(body.tasks.map((t) => [t.id, t]));
    expect(byId.get(b)?.startDate).toBe("2026-03-07");
    expect(byId.get(b)?.endDate).toBe("2026-03-08");
    expect(byId.get(c)?.startDate).toBe("2026-03-10");
  });

  it("returns the whole plan and lets a tech read but not change it", async () => {
    const r = await call("GET", `${base()}/plan`);
    expect(r.statusCode).toBe(200);
    expect(r.json().tasks).toHaveLength(3);
    expect(r.json().dependencies).toHaveLength(2);
    const denied = await call("POST", `${base()}/tasks`, { name: "Nope" }, tech);
    expect(denied.statusCode).toBe(403);
  });

  it("deletes a task and its dependencies, and turns off PMI extras when planning is off", async () => {
    const del = await call("DELETE", `${base()}/tasks/${ids[1]}`);
    expect(del.statusCode).toBe(204);
    const r = await call("GET", `${base()}/plan`);
    expect(r.json().tasks).toHaveLength(2);
    expect(r.json().dependencies).toHaveLength(0);
    const off = await call("PUT", `${base()}/plan/settings`, { planEnabled: false });
    expect(off.json().pmiTools).toBe(false);
  });
});
