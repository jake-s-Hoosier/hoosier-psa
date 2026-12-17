-- 0034_autopay
-- Provider-neutral autopay (docs/10): stored payment methods (tokens only, never card or bank numbers), a customer's
-- written authorisation to be charged, and the schedule of charges with their retries. No provider is connected yet,
-- so nothing here can move money; the engine is tested against a fake provider and real providers come as adapters.

CREATE TABLE payments.payment_method (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id    bigint NOT NULL REFERENCES crm.company (id),
  provider      text NOT NULL CHECK (provider IN ('wisepay', 'global_payments', 'stripe', 'test')),
  kind          text NOT NULL CHECK (kind IN ('card', 'ach')),
  provider_customer_ref text,
  provider_token text NOT NULL CHECK (length(btrim(provider_token)) > 0),   -- the provider's token for the method
  brand         text,                                                        -- Visa, Mastercard, or the bank name
  last_four     text CHECK (last_four ~ '^[0-9]{4}$'),
  exp_month     integer CHECK (exp_month BETWEEN 1 AND 12),
  exp_year      integer CHECK (exp_year BETWEEN 2000 AND 2100),
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'removed')),
  is_default    boolean NOT NULL DEFAULT false,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_token)
);
CREATE INDEX payment_method_company_idx ON payments.payment_method (company_id);
CREATE UNIQUE INDEX payment_method_one_default ON payments.payment_method (company_id)
  WHERE is_default AND status = 'active';
SELECT sys.attach_standard_triggers('payments.payment_method');

-- A customer's standing permission to charge a method for their invoices. One live enrolment per customer.
CREATE TABLE payments.autopay_enrolment (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id    bigint NOT NULL REFERENCES crm.company (id),
  payment_method_id bigint NOT NULL REFERENCES payments.payment_method (id),
  timing        text NOT NULL DEFAULT 'on_due_date' CHECK (timing IN ('on_posting', 'on_due_date', 'days_before_due')),
  days_before   integer CHECK (days_before BETWEEN 1 AND 60),
  max_amount    numeric(14,2) CHECK (max_amount > 0),          -- a bigger invoice is held for a person, not charged
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'canceled')),
  paused_reason text,
  authorized_by_name text NOT NULL CHECK (length(btrim(authorized_by_name)) > 0),
  authorized_at timestamptz NOT NULL,
  authorization_source text NOT NULL CHECK (authorization_source IN ('portal', 'phone', 'paper', 'email', 'carried_over')),
  authorization_note text,                                      -- agreement version, form reference, call reference
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT autopay_days_before_needed CHECK ((timing = 'days_before_due') = (days_before IS NOT NULL))
);
CREATE UNIQUE INDEX autopay_one_live_per_company ON payments.autopay_enrolment (company_id) WHERE status <> 'canceled';
SELECT sys.attach_standard_triggers('payments.autopay_enrolment');

-- One row per attempt to charge an invoice. A failure schedules the next attempt as a new row.
CREATE TABLE payments.autopay_charge (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrolment_id  bigint NOT NULL REFERENCES payments.autopay_enrolment (id),
  invoice_id    bigint NOT NULL REFERENCES billing.invoice (id),
  attempt       integer NOT NULL CHECK (attempt >= 1),
  scheduled_for date NOT NULL,
  amount        numeric(14,2) NOT NULL CHECK (amount > 0),
  status        text NOT NULL DEFAULT 'scheduled'
                CHECK (status IN ('scheduled', 'processing', 'succeeded', 'failed', 'held', 'canceled')),
  idempotency_key text NOT NULL UNIQUE,
  payment_id    bigint REFERENCES payments.payment (id),
  failure_code  text,
  failure_message text,
  attempted_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (invoice_id, attempt),
  CONSTRAINT charge_success_has_payment CHECK (status <> 'succeeded' OR payment_id IS NOT NULL)
);
CREATE INDEX autopay_charge_due_idx ON payments.autopay_charge (scheduled_for) WHERE status = 'scheduled';
CREATE INDEX autopay_charge_enrolment_idx ON payments.autopay_charge (enrolment_id);
SELECT sys.attach_standard_triggers('payments.autopay_charge');
