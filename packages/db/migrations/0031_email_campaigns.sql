-- 0031: email templates and campaigns (record-only sending).
--
-- A campaign sends one template to the contacts in a contact segment. "Preparing" a campaign works out who
-- would get it (skipping contacts who opted out of marketing or have no email address) and renders each
-- person's subject and body. "Sending" goes through a marketing sender. Until one is chosen and configured the
-- only sender is record-only: it marks each recipient as recorded and puts a "RECORDED (not sent)" email on
-- the contact's timeline. Nothing leaves the building from here.

CREATE TABLE crm.email_template (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       citext NOT NULL UNIQUE,
  subject    text NOT NULL CHECK (length(btrim(subject)) BETWEEN 1 AND 300),
  body       text NOT NULL CHECK (length(btrim(body)) > 0),
  is_active  boolean NOT NULL DEFAULT true,
  created_by bigint REFERENCES iam.member (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
SELECT sys.attach_standard_triggers('crm.email_template');

CREATE TABLE crm.campaign (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        citext NOT NULL UNIQUE,
  description text,
  template_id bigint NOT NULL REFERENCES crm.email_template (id),
  segment_id  bigint NOT NULL REFERENCES crm.segment (id),
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'prepared', 'recorded')),
  prepared_at timestamptz,
  recorded_at timestamptz,
  sender      text,
  created_by  bigint REFERENCES iam.member (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
SELECT sys.attach_standard_triggers('crm.campaign');

CREATE TABLE crm.campaign_recipient (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  campaign_id      bigint NOT NULL REFERENCES crm.campaign (id) ON DELETE CASCADE,
  contact_id       bigint NOT NULL REFERENCES crm.contact (id),
  company_id       bigint NOT NULL REFERENCES crm.company (id),
  email            text,
  status           text NOT NULL DEFAULT 'queued'
                   CHECK (status IN ('queued', 'skipped_opt_out', 'skipped_no_email', 'recorded')),
  rendered_subject text,
  rendered_body    text,
  recorded_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (campaign_id, contact_id)
);
CREATE INDEX crm_campaign_recipient_campaign_idx ON crm.campaign_recipient (campaign_id, status);
SELECT sys.attach_standard_triggers('crm.campaign_recipient');
