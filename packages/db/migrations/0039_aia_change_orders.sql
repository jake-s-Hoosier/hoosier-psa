-- 0039_aia_change_orders
-- Change orders on an AIA progress-billing project. A change order is an agreed change to the contract sum: it raises
-- or lowers the project's fixed fee and the schedule of values together (either a new SOV line for added work, or an
-- adjustment to an existing line), so the schedule keeps adding up to the contract. Applications already billed are
-- never rewritten. Optionally a change order is linked to the approved PMI change request it came from.

CREATE TABLE project.change_order (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id        bigint NOT NULL REFERENCES project.project (id),
  number            integer NOT NULL CHECK (number > 0),
  title             text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  amount            numeric(14,2) NOT NULL CHECK (amount <> 0),   -- plus adds to the contract, minus takes away
  sov_line_id       bigint NOT NULL REFERENCES project.sov_line (id),
  added_line        boolean NOT NULL,                              -- true when the change order created that SOV line
  approved_on       date NOT NULL,
  change_request_id bigint REFERENCES project.change_request (id),
  created_by_member_id bigint REFERENCES iam.member (id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number)
);
CREATE UNIQUE INDEX change_order_one_per_request ON project.change_order (change_request_id)
  WHERE change_request_id IS NOT NULL;
SELECT sys.attach_standard_triggers('project.change_order');
