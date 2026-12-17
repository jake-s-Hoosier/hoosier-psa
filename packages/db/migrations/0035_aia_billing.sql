-- 0035_aia_billing
-- AIA-style progress billing with retainage (docs/05). A fixed-fee project can opt in: its contract sum is split into
-- a schedule of values, each pay application bills the work completed (and materials stored) against those lines, a
-- percentage is held back as retainage, and held retainage is released later. The project manager decides per project.
-- A billed application writes an ordinary draft invoice (fee lines for the work, one adjustment line for the change in
-- retainage held), so posting, payments and the QuickBooks queue work as they do for any invoice.

ALTER TABLE project.project
  ADD COLUMN aia_billing boolean NOT NULL DEFAULT false,
  ADD COLUMN retainage_pct numeric(5,2) NOT NULL DEFAULT 0 CHECK (retainage_pct BETWEEN 0 AND 100);

CREATE TABLE project.sov_line (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id      bigint NOT NULL REFERENCES project.project (id),
  line_no         integer NOT NULL CHECK (line_no > 0),
  description     text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 300),
  scheduled_value numeric(14,2) NOT NULL CHECK (scheduled_value > 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, line_no)
);
SELECT sys.attach_standard_triggers('project.sov_line');

CREATE TABLE project.pay_application (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id      bigint NOT NULL REFERENCES project.project (id),
  app_no          integer NOT NULL CHECK (app_no > 0),
  period_to       date NOT NULL,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'billed')),
  retainage_pct   numeric(5,2) NOT NULL CHECK (retainage_pct BETWEEN 0 AND 100),  -- the rate when it was made
  retainage_release numeric(14,2) NOT NULL DEFAULT 0 CHECK (retainage_release >= 0),
  notes           text,
  invoice_id      bigint REFERENCES billing.invoice (id),
  -- Figures fixed when the application is billed (the AIA G702 summary).
  gross_to_date   numeric(14,2),
  retainage_held  numeric(14,2),
  current_due     numeric(14,2),
  billed_at       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, app_no),
  CONSTRAINT pay_app_billed_has_figures CHECK (
    status = 'draft' OR (invoice_id IS NOT NULL AND gross_to_date IS NOT NULL
                         AND retainage_held IS NOT NULL AND current_due IS NOT NULL))
);
CREATE UNIQUE INDEX pay_application_one_draft ON project.pay_application (project_id) WHERE status = 'draft';
SELECT sys.attach_standard_triggers('project.pay_application');

CREATE TABLE project.pay_application_line (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pay_application_id bigint NOT NULL REFERENCES project.pay_application (id) ON DELETE CASCADE,
  sov_line_id     bigint NOT NULL REFERENCES project.sov_line (id),
  work_this_period   numeric(14,2) NOT NULL DEFAULT 0 CHECK (work_this_period >= 0),
  stored_this_period numeric(14,2) NOT NULL DEFAULT 0 CHECK (stored_this_period >= 0),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pay_application_id, sov_line_id)
);
SELECT sys.attach_standard_triggers('project.pay_application_line');
