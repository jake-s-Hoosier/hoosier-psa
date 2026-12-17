-- 0033_project_plan
-- Project planning prototype (docs/05): a work breakdown under the existing project and phase tables, with
-- finish-to-start dependencies. Planning tools are off unless the project manager turns them on at setup, and they
-- choose a methodology then. Nothing here touches billing, time or ConnectWise.

ALTER TABLE project.project
  ADD COLUMN plan_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN methodology text NOT NULL DEFAULT 'simple'
    CHECK (methodology IN ('simple', 'waterfall', 'agile', 'hybrid', 'pmi')),
  -- PMI-style extras (risk register, change control) for projects that want them.
  ADD COLUMN pmi_tools boolean NOT NULL DEFAULT false;

CREATE TABLE project.task (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id     bigint NOT NULL REFERENCES project.project (id),
  phase_id       bigint REFERENCES project.phase (id),
  name           text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 300),
  notes          text,
  sort_order     integer NOT NULL DEFAULT 0,
  start_date     date,
  end_date       date,
  percent_complete integer NOT NULL DEFAULT 0 CHECK (percent_complete BETWEEN 0 AND 100),
  is_milestone   boolean NOT NULL DEFAULT false,
  assignee_member_id bigint REFERENCES iam.member (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT task_dates CHECK (end_date IS NULL OR start_date IS NULL OR end_date >= start_date)
);
CREATE INDEX task_project_idx ON project.task (project_id, sort_order);
SELECT sys.attach_standard_triggers('project.task');

-- "task_id cannot start until depends_on_task_id finishes", plus an optional gap in days.
CREATE TABLE project.task_dependency (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  task_id            bigint NOT NULL REFERENCES project.task (id) ON DELETE CASCADE,
  depends_on_task_id bigint NOT NULL REFERENCES project.task (id) ON DELETE CASCADE,
  lag_days           integer NOT NULL DEFAULT 0 CHECK (lag_days BETWEEN -365 AND 365),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, depends_on_task_id),
  CHECK (task_id <> depends_on_task_id)
);
CREATE INDEX task_dependency_dep_idx ON project.task_dependency (depends_on_task_id);
SELECT sys.attach_standard_triggers('project.task_dependency');
