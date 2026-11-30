-- 0025_invoice_email
-- A record of every invoice email: who it went to, what it said, and whether it was sent. Outside production
-- (and in production until sending is switched on) the app only records a 'previewed' row and sends nothing,
-- so the whole flow can be tried safely. The PDF is rebuilt from the invoice when needed, not stored here.

CREATE TABLE billing.invoice_email (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_id    bigint NOT NULL REFERENCES billing.invoice (id),
  to_addresses  text[] NOT NULL CHECK (cardinality(to_addresses) > 0),
  subject       text NOT NULL,
  body          text NOT NULL,
  status        text NOT NULL CHECK (status IN ('previewed', 'sent', 'failed')),
  error         text,
  redirected_to text,                       -- set when a test redirect replaced the real recipients
  sent_at       timestamptz,
  created_by    bigint REFERENCES iam.member (id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'sent' OR sent_at IS NOT NULL)
);
CREATE INDEX invoice_email_invoice_idx ON billing.invoice_email (invoice_id);
SELECT sys.attach_standard_triggers('billing.invoice_email');
