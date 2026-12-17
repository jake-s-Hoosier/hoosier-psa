import { withActor } from "@hoosier/db";
import { idSchema } from "@hoosier/shared";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { HttpError } from "../errors.js";
import {
  FIELD_KEYS,
  FIELD_LABELS,
  type FormField,
  type LeadForm,
  RateLimiter,
  normalizeFields,
  processSubmission,
  recordRejected,
  validateSubmission,
} from "../forms/engine.js";

const params = z.object({ id: idSchema });
const slugParams = z.object({ slug: z.string().regex(/^[a-z0-9][a-z0-9-]{2,59}$/) });

const fieldInput = z.object({ key: z.enum(FIELD_KEYS), required: z.boolean() });
const formInput = z.object({
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{2,59}$/, "Use 3-60 lowercase letters, digits or dashes"),
  name: z.string().trim().min(1).max(200),
  heading: z.string().trim().max(200).nullish(),
  intro: z.string().trim().max(2000).nullish(),
  fields: z.array(fieldInput).min(1).max(FIELD_KEYS.length),
  sourceTag: z.string().trim().min(1).max(120),
  lifecycleStageId: idSchema.nullish(),
  ownerMemberId: idSchema.nullish(),
  successMessage: z.string().trim().min(1).max(500).optional(),
  isActive: z.boolean().optional(),
});
const formPatch = formInput.partial().omit({ slug: true });

interface FormRow {
  id: string;
  slug: string;
  name: string;
  heading: string | null;
  intro: string | null;
  fields: unknown;
  source_tag: string;
  lifecycle_stage_id: string | null;
  owner_member_id: string | null;
  success_message: string;
  is_active: boolean;
  created_at: string;
  submissions?: string;
  last_submission?: string | null;
}

const present = (r: FormRow) => ({
  id: Number(r.id),
  slug: r.slug,
  name: r.name,
  heading: r.heading,
  intro: r.intro,
  fields: normalizeFields(r.fields),
  sourceTag: r.source_tag,
  lifecycleStageId: r.lifecycle_stage_id ? Number(r.lifecycle_stage_id) : null,
  ownerMemberId: r.owner_member_id ? Number(r.owner_member_id) : null,
  successMessage: r.success_message,
  isActive: r.is_active,
  createdAt: r.created_at,
  ...(r.submissions !== undefined
    ? { submissions: Number(r.submissions), lastSubmission: r.last_submission ?? null }
    : {}),
});

const esc = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string,
  );

function landingPage(f: {
  slug: string;
  name: string;
  heading: string | null;
  intro: string | null;
  fields: FormField[];
}) {
  const inputs = f.fields
    .map((fl) => {
      const label = `${esc(FIELD_LABELS[fl.key])}${fl.required ? " *" : ""}`;
      const req = fl.required ? " required" : "";
      const ctl =
        fl.key === "message"
          ? `<textarea name="${fl.key}" rows="4" maxlength="3000"${req}></textarea>`
          : `<input name="${fl.key}" type="${fl.key === "email" ? "email" : fl.key === "phone" ? "tel" : "text"}" maxlength="200"${req}>`;
      return `<label>${label}${ctl}</label>`;
    })
    .join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(f.heading ?? f.name)}</title>
<style>body{font-family:system-ui,Segoe UI,sans-serif;background:#f4f6f8;margin:0;padding:24px;color:#1b2430}
main{max-width:480px;margin:0 auto;background:#fff;border-radius:10px;padding:28px;box-shadow:0 1px 4px #0002}
h1{margin:0 0 8px;font-size:22px}p{color:#4a5565}label{display:block;margin:14px 0;font-size:14px;font-weight:600}
input,textarea{display:block;width:100%;box-sizing:border-box;margin-top:6px;padding:10px;border:1px solid #c3cad3;border-radius:6px;font:inherit}
button{background:#0b5cad;color:#fff;border:0;border-radius:6px;padding:11px 20px;font:inherit;font-weight:600;cursor:pointer}
.hp{position:absolute;left:-5000px}#msg{margin-top:16px}.err{color:#b42318}.ok{color:#067647;font-weight:600}</style></head><body><main>
<h1>${esc(f.heading ?? f.name)}</h1>${f.intro ? `<p>${esc(f.intro)}</p>` : ""}
<form id="f" novalidate>
${inputs}
<div class="hp" aria-hidden="true"><label>Leave this empty<input name="website_url" tabindex="-1" autocomplete="off"></label></div>
<button type="submit">Send</button><div id="msg" role="status"></div></form></main>
<script>
var form=document.getElementById("f"),msg=document.getElementById("msg");
form.addEventListener("submit",function(e){e.preventDefault();msg.className="";msg.textContent="Sending...";
var d={};new FormData(form).forEach(function(v,k){d[k]=v});
fetch("/api/v1/public/forms/${f.slug}/submit",{method:"POST",headers:{"content-type":"application/json","x-requested-with":"hoosier-psa"},body:JSON.stringify(d)})
.then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})})
.then(function(x){if(x.ok){form.style.display="none";msg.className="ok";msg.textContent=x.j.message}else{msg.className="err";msg.textContent=(x.j.errors&&x.j.errors.join(". "))||x.j.detail||x.j.title||"Something went wrong"}})
.catch(function(){msg.className="err";msg.textContent="Could not send. Please try again."})});
</script></body></html>`;
}

/** Lead capture forms. Admin routes sit under /api/v1/forms; the public ones under /api/v1/public/forms and /f/:slug. */
export const formRoutes: FastifyPluginAsync<{ limiter?: RateLimiter }> = async (app, opts) => {
  const limiter = opts.limiter ?? new RateLimiter();
  const read = { config: { perm: "crm.company.read" as const } };
  const write = { config: { perm: "crm.company.write" as const } };
  // Public routes: nobody is signed in, so the permission rule is the sign-in one (it never loads a member).
  const open = { config: { perm: "signin" as const } };

  async function loadForm(slug: string, activeOnly: boolean): Promise<FormRow | null> {
    const r = await app.pool.query<FormRow>(
      `SELECT * FROM crm.lead_form WHERE slug = $1 ${activeOnly ? "AND is_active" : ""}`,
      [slug],
    );
    return r.rows[0] ?? null;
  }
  async function accepting(): Promise<boolean> {
    const r = await app.pool.query<{ accept_submissions: boolean }>(
      "SELECT accept_submissions FROM crm.form_setting WHERE id = 1",
    );
    return r.rows[0]?.accept_submissions === true;
  }

  // ---- Admin -------------------------------------------------------------------------------------------------
  app.get("/api/v1/forms", read, async () => {
    const r = await app.pool.query<FormRow>(
      `SELECT f.*, (SELECT count(*) FROM crm.form_submission s WHERE s.form_id = f.id AND s.status IN ('processed','duplicate')) AS submissions,
              (SELECT max(created_at) FROM crm.form_submission s WHERE s.form_id = f.id) AS last_submission
         FROM crm.lead_form f ORDER BY f.name`,
    );
    return { items: r.rows.map(present), acceptSubmissions: await accepting() };
  });

  app.put("/api/v1/forms/settings", write, async (req) => {
    const body = z.object({ acceptSubmissions: z.boolean() }).parse(req.body);
    await withActor(app.pool, req.memberId, (c) =>
      c.query("UPDATE crm.form_setting SET accept_submissions = $1 WHERE id = 1", [
        body.acceptSubmissions,
      ]),
    );
    return { acceptSubmissions: body.acceptSubmissions };
  });

  app.post("/api/v1/forms", write, async (req, reply) => {
    const body = formInput.parse(req.body);
    const fields = normalizeFields(body.fields);
    const row = await withActor(app.pool, req.memberId, async (c) => {
      const dup = await c.query("SELECT 1 FROM crm.lead_form WHERE slug = $1", [body.slug]);
      if (dup.rows[0])
        throw new HttpError(409, "Address in use", "Another form already uses that address");
      const r = await c.query<FormRow>(
        `INSERT INTO crm.lead_form (slug, name, heading, intro, fields, source_tag, lifecycle_stage_id, owner_member_id, success_message, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9, 'Thank you. We will be in touch soon.'),$10) RETURNING *`,
        [
          body.slug,
          body.name,
          body.heading ?? null,
          body.intro ?? null,
          JSON.stringify(fields),
          body.sourceTag,
          body.lifecycleStageId ?? null,
          body.ownerMemberId ?? null,
          body.successMessage ?? null,
          body.isActive ?? false,
        ],
      );
      return r.rows[0] as FormRow;
    });
    return reply.status(201).send(present(row));
  });

  app.patch("/api/v1/forms/:id", write, async (req) => {
    const { id } = params.parse(req.params);
    const body = formPatch.parse(req.body);
    const row = await withActor(app.pool, req.memberId, async (c) => {
      const cur = await c.query<FormRow>("SELECT * FROM crm.lead_form WHERE id = $1 FOR UPDATE", [
        id,
      ]);
      if (!cur.rows[0]) throw new HttpError(404, "Not found", "No such form");
      const o = cur.rows[0];
      const r = await c.query<FormRow>(
        `UPDATE crm.lead_form SET name=$2, heading=$3, intro=$4, fields=$5, source_tag=$6, lifecycle_stage_id=$7,
                owner_member_id=$8, success_message=$9, is_active=$10 WHERE id=$1 RETURNING *`,
        [
          id,
          body.name ?? o.name,
          body.heading === undefined ? o.heading : body.heading,
          body.intro === undefined ? o.intro : body.intro,
          JSON.stringify(body.fields ? normalizeFields(body.fields) : normalizeFields(o.fields)),
          body.sourceTag ?? o.source_tag,
          body.lifecycleStageId === undefined ? o.lifecycle_stage_id : body.lifecycleStageId,
          body.ownerMemberId === undefined ? o.owner_member_id : body.ownerMemberId,
          body.successMessage ?? o.success_message,
          body.isActive ?? o.is_active,
        ],
      );
      return r.rows[0] as FormRow;
    });
    return present(row);
  });

  app.get("/api/v1/forms/:id/submissions", read, async (req) => {
    const { id } = params.parse(req.params);
    const r = await app.pool.query(
      `SELECT s.id, s.status, s.company_id, s.contact_id, s.created_at, s.error, s.payload,
              co.name AS company_name
         FROM crm.form_submission s LEFT JOIN crm.company co ON co.id = s.company_id
        WHERE s.form_id = $1 ORDER BY s.id DESC LIMIT 100`,
      [id],
    );
    return {
      items: r.rows.map((x) => ({
        id: Number(x.id),
        status: x.status,
        companyId: x.company_id ? Number(x.company_id) : null,
        contactId: x.contact_id ? Number(x.contact_id) : null,
        companyName: x.company_name,
        createdAt: x.created_at,
        error: x.error,
        email: typeof x.payload?.email === "string" ? x.payload.email : null,
      })),
    };
  });

  // ---- Public ------------------------------------------------------------------------------------------------
  app.get("/api/v1/public/forms/:slug", open, async (req) => {
    const { slug } = slugParams.parse(req.params);
    const f = await loadForm(slug, true);
    if (!f || !(await accepting()))
      throw new HttpError(404, "Not found", "This form is not available");
    const p = present(f);
    return { slug: p.slug, name: p.name, heading: p.heading, intro: p.intro, fields: p.fields };
  });

  app.post("/api/v1/public/forms/:slug/submit", open, async (req, reply) => {
    const { slug } = slugParams.parse(req.params);
    const f = await loadForm(slug, true);
    if (!f || !(await accepting()))
      throw new HttpError(404, "Not found", "This form is not available");
    if (!limiter.allow(`${req.ip}|${slug}`))
      throw new HttpError(429, "Too many requests", "Please wait a few minutes and try again");
    const input = (req.body ?? {}) as Record<string, unknown>;
    const form: LeadForm = {
      id: Number(f.id),
      slug: f.slug,
      name: f.name,
      sourceTag: f.source_tag,
      lifecycleStageId: f.lifecycle_stage_id ? Number(f.lifecycle_stage_id) : null,
      ownerMemberId: f.owner_member_id ? Number(f.owner_member_id) : null,
      fields: normalizeFields(f.fields),
    };
    // Hidden field only a script fills in: pretend it worked, keep a record, make no lead.
    if (typeof input.website_url === "string" && input.website_url.trim() !== "") {
      await recordRejected(app.pool, form.id, "spam", { email: input.email ?? null });
      return reply.send({ ok: true, message: f.success_message });
    }
    const { values, errors } = validateSubmission(form.fields, input);
    if (errors.length > 0)
      return reply.status(400).send({ ok: false, title: "Check the form", errors });
    await processSubmission(app.pool, form, values, values);
    return reply.send({ ok: true, message: f.success_message });
  });

  app.get("/f/:slug", open, async (req, reply) => {
    const { slug } = slugParams.parse(req.params);
    const f = await loadForm(slug, true);
    if (!f || !(await accepting()))
      throw new HttpError(404, "Not found", "This form is not available");
    const p = present(f);
    return reply
      .type("text/html; charset=utf-8")
      .header("x-frame-options", "SAMEORIGIN")
      .header("cache-control", "no-store")
      .send(landingPage(p));
  });
};
