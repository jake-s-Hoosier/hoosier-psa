-- 0038_project_pmi
-- PMI extras for projects that switch them on: a risk register and change control. Both are records for the project
-- manager and the customer conversation; nothing here changes billing, fees, time or tickets. An approved change
-- request records its cost and schedule effect, and a person still edits the fee or the plan by hand.

CREATE TABLE project.risk (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id       bigint NOT NULL REFERENCES project.project (id) ON DELETE CASCADE,
  title            text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  description      text,
  probability      smallint NOT NULL DEFAULT 3 CHECK (probability BETWEEN 1 AND 5),
  impact           smallint NOT NULL DEFAULT 3 CHECK (impact BETWEEN 1 AND 5),
  score            smallint GENERATED ALWAYS AS (probability * impact) STORED,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'mitigating', 'occurred', 'closed')),
  mitigation       text,
  owner_member_id  bigint REFERENCES iam.member (id),
  review_date      date,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX risk_project_idx ON project.risk (project_id, status);
SELECT sys.attach_standard_triggers('project.risk');

CREATE TABLE project.change_request (
  id                    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id            bigint NOT NULL REFERENCES project.project (id) ON DELETE CASCADE,
  number                integer NOT NULL,                       -- 1, 2, 3 ... within the project
  title                 text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  description           text,
  reason                text,
  cost_impact           numeric(14,2) NOT NULL DEFAULT 0,       -- may be negative (a credit)
  schedule_impact_days  integer NOT NULL DEFAULT 0,
  status                text NOT NULL DEFAULT 'draft'
                        CHECK (status IN ('draft', 'submitted', 'approved', 'rejected', 'implemented')),
  requested_by_member_id bigint REFERENCES iam.member (id),
  decided_by_member_id  bigint REFERENCES iam.member (id),
  decided_at            timestamptz,
  decision_note         text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number),
  CONSTRAINT change_decided_has_who CHECK (
    status NOT IN ('approved', 'rejected', 'implemented') OR (decided_by_member_id IS NOT NULL AND decided_at IS NOT NULL))
);
SELECT sys.attach_standard_triggers('project.change_request');
