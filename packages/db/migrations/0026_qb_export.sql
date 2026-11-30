-- 0026_qb_export
-- The queue between the PSA and QuickBooks Desktop (docs/06). Posting or choosing "send to QuickBooks" only adds a
-- row here; the QuickBooks Web Connector, which runs on the QuickBooks server, collects rows when it next calls.
-- Nothing here talks to QuickBooks by itself, and the Web Connector endpoint only exists in test environments
-- (development/uat) pointed at one named company file.

CREATE SCHEMA accounting;

CREATE TABLE accounting.export_item (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind           text NOT NULL CHECK (kind IN ('preflight', 'customer', 'invoice')),
  subject_id     bigint,                       -- company id for 'customer', invoice id for 'invoice'
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'done', 'error')),
  step           text NOT NULL DEFAULT 'query' CHECK (step IN ('query', 'add')),
  qb_list_id     text,                         -- the customer's ListID once known
  qb_txn_id      text,                         -- the invoice's TxnID once known
  qb_edit_sequence text,
  adopted        boolean NOT NULL DEFAULT false, -- true when QuickBooks already had it and we linked to it
  error_code     integer,
  error_message  text,
  result         jsonb,                        -- the QuickBooks check's findings
  attempts       integer NOT NULL DEFAULT 0,
  created_by     bigint REFERENCES iam.member (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  finished_at    timestamptz,
  CHECK ((kind = 'preflight') = (subject_id IS NULL))
);
-- One live item per record, so a double click cannot queue the same invoice twice.
CREATE UNIQUE INDEX export_item_live_uq ON accounting.export_item (kind, subject_id)
  WHERE status IN ('pending', 'in_progress') AND subject_id IS NOT NULL;
CREATE INDEX export_item_status_idx ON accounting.export_item (status, id);
SELECT sys.attach_standard_triggers('accounting.export_item');

ALTER TABLE billing.invoice
  ADD COLUMN qb_txn_id text,
  ADD COLUMN qb_edit_sequence text,
  ADD COLUMN qb_exported_at timestamptz;
