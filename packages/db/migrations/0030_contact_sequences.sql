-- 0030: contact sequences (tracks).
--
-- A sequence is an ordered list of steps with waits between them (a task, a call to make, or an email to
-- review). A person is enrolled by hand; the engine hands each step to the owner when it falls due. Email
-- steps only ever produce a DRAFT on the timeline for someone to review and send: nothing here sends mail.
-- Enrolment stops when someone stops it, and contacts who opted out of marketing never get email drafts.

CREATE TABLE crm.sequence (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        citext NOT NULL UNIQUE,
  description text,
  is_active   boolean NOT NULL DEFAULT true,
  created_by  bigint REFERENCES iam.member (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
SELECT sys.attach_standard_triggers('crm.sequence');

CREATE TABLE crm.sequence_step (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sequence_id bigint NOT NULL REFERENCES crm.sequence (id) ON DELETE CASCADE,
  step_index  int NOT NULL CHECK (step_index >= 0),
  kind        text NOT NULL CHECK (kind IN ('task', 'call', 'email_draft')),
  -- Days to wait after the previous step (after enrolment, for the first step).
  delay_days  int NOT NULL DEFAULT 0 CHECK (delay_days BETWEEN 0 AND 365),
  subject     text NOT NULL CHECK (length(btrim(subject)) BETWEEN 1 AND 300),
  body        text,
  UNIQUE (sequence_id, step_index)
);
SELECT sys.attach_standard_triggers('crm.sequence_step');

CREATE TABLE crm.sequence_enrollment (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sequence_id        bigint NOT NULL REFERENCES crm.sequence (id),
  contact_id         bigint NOT NULL REFERENCES crm.contact (id),
  company_id         bigint NOT NULL REFERENCES crm.company (id),
  assigned_member_id bigint REFERENCES iam.member (id),
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'stopped')),
  next_step_index    int NOT NULL DEFAULT 0,
  next_due_at        timestamptz,
  stop_reason        text,
  enrolled_by        bigint REFERENCES iam.member (id),
  started_at         timestamptz NOT NULL DEFAULT now(),
  ended_at           timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
-- A contact is in a given sequence at most once at a time.
CREATE UNIQUE INDEX crm_sequence_enrollment_active_uidx
  ON crm.sequence_enrollment (sequence_id, contact_id) WHERE status = 'active';
CREATE INDEX crm_sequence_enrollment_due_idx
  ON crm.sequence_enrollment (next_due_at) WHERE status = 'active';
SELECT sys.attach_standard_triggers('crm.sequence_enrollment');

ALTER TABLE crm.activity ADD COLUMN sequence_enrollment_id bigint REFERENCES crm.sequence_enrollment (id);
