-- 0029_automation_and_crm_lifecycle
-- PROTOTYPE (docs/13-crm-and-automation.md, ADR 0013). Everything here is off until switched on:
--   * automation.setting.capture_events is false, so the capture triggers return immediately and no event is
--     recorded;
--   * a new workflow is disabled and in dry-run mode, and dry-run only records what it would have done;
--   * email and webhook actions are never executed by this version, in any mode.
-- It adds no behavior to existing screens. Existing rows are not changed (lifecycle stage starts empty).

-- ---------------------------------------------------------------------------------------------------
-- CRM: lifecycle stage and lead score on companies and contacts
-- ---------------------------------------------------------------------------------------------------
CREATE TABLE crm.lifecycle_stage (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        citext NOT NULL UNIQUE,
  sort_order  integer NOT NULL,
  is_customer boolean NOT NULL DEFAULT false,
  is_active   boolean NOT NULL DEFAULT true
);
INSERT INTO crm.lifecycle_stage (name, sort_order, is_customer) VALUES
  ('Lead', 10, false),
  ('Marketing qualified', 20, false),
  ('Sales qualified', 30, false),
  ('Opportunity', 40, false),
  ('Customer', 50, true),
  ('Former customer', 60, false),
  ('Not a fit', 70, false);

ALTER TABLE crm.company
  ADD COLUMN lifecycle_stage_id bigint REFERENCES crm.lifecycle_stage (id),
  ADD COLUMN lead_score integer NOT NULL DEFAULT 0 CHECK (lead_score BETWEEN 0 AND 100);
ALTER TABLE crm.contact
  ADD COLUMN lifecycle_stage_id bigint REFERENCES crm.lifecycle_stage (id),
  ADD COLUMN lead_score integer NOT NULL DEFAULT 0 CHECK (lead_score BETWEEN 0 AND 100);
CREATE INDEX company_lifecycle_idx ON crm.company (lifecycle_stage_id) WHERE lifecycle_stage_id IS NOT NULL;
CREATE INDEX contact_lifecycle_idx ON crm.contact (lifecycle_stage_id) WHERE lifecycle_stage_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------------
-- Automation engine
-- ---------------------------------------------------------------------------------------------------
CREATE SCHEMA automation;

-- One row. While capture_events is false the database records no events at all (zero effect on imports).
CREATE TABLE automation.setting (
  id             smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  capture_events boolean NOT NULL DEFAULT false,
  updated_at     timestamptz NOT NULL DEFAULT now()
);
INSERT INTO automation.setting (id) VALUES (1);
SELECT sys.attach_standard_triggers('automation.setting');

-- Things that happened, recorded by triggers (or by hand for testing). Append-only.
CREATE TABLE automation.event (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_type      text NOT NULL CHECK (length(event_type) BETWEEN 3 AND 100),
  entity_type     text NOT NULL,
  entity_id       bigint NOT NULL,
  company_id      bigint REFERENCES crm.company (id),
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  actor_member_id bigint REFERENCES iam.member (id),
  processed_at    timestamptz
);
CREATE INDEX event_pending_idx ON automation.event (id) WHERE processed_at IS NULL;
CREATE INDEX event_company_idx ON automation.event (company_id, occurred_at DESC);

CREATE TABLE automation.workflow (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          citext NOT NULL UNIQUE,
  description   text,
  trigger_event text NOT NULL CHECK (length(trigger_event) BETWEEN 3 AND 100),
  conditions    jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(conditions) = 'array'),
  actions       jsonb NOT NULL CHECK (jsonb_typeof(actions) = 'array' AND jsonb_array_length(actions) BETWEEN 1 AND 20),
  is_enabled    boolean NOT NULL DEFAULT false,
  mode          text NOT NULL DEFAULT 'dry_run' CHECK (mode IN ('dry_run', 'live')),
  created_by    bigint REFERENCES iam.member (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workflow_trigger_idx ON automation.workflow (trigger_event) WHERE is_enabled;
SELECT sys.attach_standard_triggers('automation.workflow');

-- One run per (workflow, event); the unique key makes re-processing an event harmless.
CREATE TABLE automation.run (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workflow_id  bigint NOT NULL REFERENCES automation.workflow (id),
  event_id     bigint NOT NULL REFERENCES automation.event (id),
  mode         text NOT NULL CHECK (mode IN ('dry_run', 'live')),  -- as it was when the run was planned
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'failed', 'cancelled')),
  completed_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workflow_id, event_id)
);
CREATE INDEX run_workflow_idx ON automation.run (workflow_id, id DESC);
SELECT sys.attach_standard_triggers('automation.run', false);

CREATE TABLE automation.run_step (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id      bigint NOT NULL REFERENCES automation.run (id) ON DELETE CASCADE,
  step_index  integer NOT NULL CHECK (step_index >= 0),
  action_type text NOT NULL,
  params      jsonb NOT NULL DEFAULT '{}'::jsonb,
  due_at      timestamptz NOT NULL,
  -- simulated = dry run, nothing was changed; blocked = external action, never executed by this version
  status      text NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'done', 'simulated', 'blocked', 'failed', 'skipped')),
  result      jsonb,
  error       text,
  executed_at timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, step_index)
);
CREATE INDEX run_step_due_idx ON automation.run_step (due_at) WHERE status = 'pending';
SELECT sys.attach_standard_triggers('automation.run_step', false);

-- ---------------------------------------------------------------------------------------------------
-- CRM activity timeline and segments
-- ---------------------------------------------------------------------------------------------------
CREATE TABLE crm.activity (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id           bigint NOT NULL REFERENCES crm.company (id),
  contact_id           bigint REFERENCES crm.contact (id),
  kind                 text NOT NULL CHECK (kind IN ('note', 'call', 'email', 'meeting', 'task', 'system')),
  direction            text CHECK (direction IN ('inbound', 'outbound')),
  subject              text NOT NULL CHECK (length(btrim(subject)) BETWEEN 1 AND 300),
  body                 text,
  occurred_at          timestamptz NOT NULL DEFAULT now(),
  due_date             date,
  completed_at         timestamptz,
  assigned_member_id   bigint REFERENCES iam.member (id),
  created_by_member_id bigint REFERENCES iam.member (id),
  origin               text NOT NULL DEFAULT 'manual' CHECK (origin IN ('manual', 'automation', 'email', 'phone', 'import', 'api')),
  automation_run_id    bigint REFERENCES automation.run (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_activity_due_only_for_task CHECK (due_date IS NULL OR kind = 'task')
);
CREATE INDEX crm_activity_company_idx ON crm.activity (company_id, occurred_at DESC);
CREATE INDEX crm_activity_contact_idx ON crm.activity (contact_id, occurred_at DESC) WHERE contact_id IS NOT NULL;
CREATE INDEX crm_activity_open_task_idx ON crm.activity (assigned_member_id, due_date)
  WHERE kind = 'task' AND completed_at IS NULL;
SELECT sys.attach_standard_triggers('crm.activity');

-- One timeline per company: the new CRM activities and the existing opportunity activities together.
-- (Ticket notes, calls and mail join this view later; each source stays in its own table.)
CREATE VIEW crm.timeline AS
  SELECT 'crm'::text AS record_source, a.id, a.company_id, a.contact_id, NULL::bigint AS opportunity_id,
         a.kind, a.direction, a.subject, a.body, a.occurred_at, a.due_date, a.completed_at,
         a.assigned_member_id, a.created_by_member_id, a.origin
    FROM crm.activity a
  UNION ALL
  SELECT 'sales'::text, s.id, o.company_id, o.contact_id, s.opportunity_id,
         s.kind, NULL::text, s.subject, s.body, s.created_at, s.due_date, s.completed_at,
         s.assigned_member_id, s.created_by_member_id, 'manual'::text
    FROM sales.activity s
    JOIN sales.opportunity o ON o.id = s.opportunity_id;

-- Saved lists. A dynamic segment stores its filter (evaluated on demand); a static one stores its members.
CREATE TABLE crm.segment (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        citext NOT NULL UNIQUE,
  description text,
  entity      text NOT NULL CHECK (entity IN ('company', 'contact')),
  kind        text NOT NULL CHECK (kind IN ('dynamic', 'static')),
  filter      jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(filter) = 'array'),
  is_active   boolean NOT NULL DEFAULT true,
  created_by  bigint REFERENCES iam.member (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
SELECT sys.attach_standard_triggers('crm.segment');

CREATE TABLE crm.segment_member (
  segment_id bigint NOT NULL REFERENCES crm.segment (id) ON DELETE CASCADE,
  entity_id  bigint NOT NULL,
  added_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (segment_id, entity_id)
);

-- ---------------------------------------------------------------------------------------------------
-- Event capture. Each trigger asks automation.capture(), which does nothing unless capture is on and
-- never records a change that automation itself made (that is what prevents loops).
-- ---------------------------------------------------------------------------------------------------
CREATE FUNCTION automation.capture(
  p_type text, p_entity_type text, p_entity_id bigint, p_company_id bigint, p_payload jsonb
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF COALESCE(current_setting('app.automation_run', true), '') <> '' THEN RETURN; END IF;
  IF NOT COALESCE((SELECT capture_events FROM automation.setting WHERE id = 1), false) THEN RETURN; END IF;
  INSERT INTO automation.event (event_type, entity_type, entity_id, company_id, payload, actor_member_id)
  VALUES (p_type, p_entity_type, p_entity_id, p_company_id, p_payload,
          NULLIF(current_setting('app.member_id', true), '')::bigint);
END $$;

CREATE FUNCTION automation.company_events() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_stage text;
  v_prev  text;
BEGIN
  SELECT name::text INTO v_stage FROM crm.lifecycle_stage WHERE id = NEW.lifecycle_stage_id;
  IF TG_OP = 'INSERT' THEN
    PERFORM automation.capture('crm.company.created', 'company', NEW.id, NEW.id,
      jsonb_build_object('companyId', NEW.id, 'name', NEW.name, 'lifecycleStage', v_stage,
                         'leadSource', NEW.lead_source, 'isLead', NEW.is_lead));
  ELSIF NEW.lifecycle_stage_id IS DISTINCT FROM OLD.lifecycle_stage_id THEN
    SELECT name::text INTO v_prev FROM crm.lifecycle_stage WHERE id = OLD.lifecycle_stage_id;
    PERFORM automation.capture('crm.company.lifecycle_changed', 'company', NEW.id, NEW.id,
      jsonb_build_object('companyId', NEW.id, 'name', NEW.name, 'lifecycleStage', v_stage,
                         'previousLifecycleStage', v_prev, 'leadScore', NEW.lead_score));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER company_automation_events AFTER INSERT OR UPDATE OF lifecycle_stage_id ON crm.company
  FOR EACH ROW EXECUTE FUNCTION automation.company_events();

CREATE FUNCTION automation.contact_events() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM automation.capture('crm.contact.created', 'contact', NEW.id, NEW.company_id,
    jsonb_build_object('contactId', NEW.id, 'companyId', NEW.company_id, 'firstName', NEW.first_name,
                       'lastName', NEW.last_name, 'title', NEW.title));
  RETURN NULL;
END $$;
CREATE TRIGGER contact_automation_events AFTER INSERT ON crm.contact
  FOR EACH ROW EXECUTE FUNCTION automation.contact_events();

CREATE FUNCTION automation.opportunity_events() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_stage sales.stage%ROWTYPE;
  v_prev  text;
BEGIN
  SELECT * INTO v_stage FROM sales.stage WHERE id = NEW.stage_id;
  IF TG_OP = 'INSERT' THEN
    PERFORM automation.capture('sales.opportunity.created', 'opportunity', NEW.id, NEW.company_id,
      jsonb_build_object('opportunityId', NEW.id, 'companyId', NEW.company_id, 'name', NEW.name,
                         'stage', v_stage.name::text, 'amount', NEW.expected_amount,
                         'ownerMemberId', NEW.owner_member_id, 'source', NEW.source));
  ELSIF NEW.stage_id IS DISTINCT FROM OLD.stage_id THEN
    SELECT name::text INTO v_prev FROM sales.stage WHERE id = OLD.stage_id;
    PERFORM automation.capture('sales.opportunity.stage_changed', 'opportunity', NEW.id, NEW.company_id,
      jsonb_build_object('opportunityId', NEW.id, 'companyId', NEW.company_id, 'name', NEW.name,
                         'stage', v_stage.name::text, 'previousStage', v_prev, 'amount', NEW.expected_amount,
                         'isWon', v_stage.is_won, 'isLost', v_stage.is_lost,
                         'ownerMemberId', NEW.owner_member_id));
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER opportunity_automation_events AFTER INSERT OR UPDATE OF stage_id ON sales.opportunity
  FOR EACH ROW EXECUTE FUNCTION automation.opportunity_events();
