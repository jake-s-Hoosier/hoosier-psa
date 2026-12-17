-- 0036_lead_forms
-- Lead capture forms and hosted landing pages (docs/13). A form is a short, fixed set of fields a prospect fills in on a
-- page the PSA hosts. A submission creates (or finds) the contact and company, tags the lead source, adds a timeline note
-- and, if the form has an owner, a follow-up task. Public submissions stay OFF until an administrator switches them on
-- (crm.form_setting), and a form must be switched on as well.

CREATE TABLE crm.form_setting (
  id                 smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  accept_submissions boolean NOT NULL DEFAULT false,
  updated_at         timestamptz NOT NULL DEFAULT now()
);
INSERT INTO crm.form_setting (id) VALUES (1);
SELECT sys.attach_standard_triggers('crm.form_setting');

CREATE TABLE crm.lead_form (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug           text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,59}$'),
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  heading        text,
  intro          text,
  -- [{"key": "email", "required": true}, ...]; keys come from a fixed list the API checks.
  fields         jsonb NOT NULL DEFAULT '[{"key":"first_name","required":true},{"key":"email","required":true}]',
  source_tag     text NOT NULL CHECK (length(btrim(source_tag)) BETWEEN 1 AND 120),
  lifecycle_stage_id bigint REFERENCES crm.lifecycle_stage (id),
  owner_member_id bigint REFERENCES iam.member (id),
  success_message text NOT NULL DEFAULT 'Thank you. We will be in touch soon.',
  is_active      boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
SELECT sys.attach_standard_triggers('crm.lead_form');

CREATE TABLE crm.form_submission (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  form_id     bigint NOT NULL REFERENCES crm.lead_form (id),
  status      text NOT NULL CHECK (status IN ('processed', 'duplicate', 'spam', 'error')),
  payload     jsonb NOT NULL,
  company_id  bigint REFERENCES crm.company (id),
  contact_id  bigint REFERENCES crm.contact (id),
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX form_submission_form_idx ON crm.form_submission (form_id, created_at DESC);
SELECT sys.attach_standard_triggers('crm.form_submission');
