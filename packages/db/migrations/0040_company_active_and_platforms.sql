-- 0040_company_active_and_platforms
-- Two additions to the customer record:
--  1. An Active / Inactive switch on the company itself. It is separate from the company status (Prospect, Credit Hold,
--     and so on) so a customer can be marked inactive without losing the status it had. Companies whose imported status
--     already says they are gone (Inactive, Former Client, Out Of Business) start out inactive.
--  2. The platforms we sold a customer: the manufacturer, the platform or product line, when it was sold, optionally
--     which site it went to, and who the manufacturer's rep was at the point of sale. One customer can have many.

ALTER TABLE crm.company ADD COLUMN is_active boolean NOT NULL DEFAULT true;

UPDATE crm.company c
   SET is_active = false
  FROM crm.company_status s
 WHERE s.id = c.status_id
   AND s.name IN ('Inactive', 'Former Client', 'Out Of Business');

CREATE INDEX company_is_active_idx ON crm.company (is_active) WHERE deleted_at IS NULL;

CREATE TABLE crm.company_platform (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id           bigint NOT NULL REFERENCES crm.company (id),
  manufacturer         text NOT NULL CHECK (length(btrim(manufacturer)) BETWEEN 1 AND 100),
  platform             text CHECK (platform IS NULL OR length(platform) <= 150),
  sold_on              date,
  site_id              bigint REFERENCES crm.site (id),
  rep_name             text CHECK (rep_name IS NULL OR length(rep_name) <= 150),   -- the manufacturer rep at the point of sale
  rep_email            text CHECK (rep_email IS NULL OR length(rep_email) <= 200),
  rep_phone            text CHECK (rep_phone IS NULL OR length(rep_phone) <= 50),
  notes                text CHECK (notes IS NULL OR length(notes) <= 2000),
  created_by_member_id bigint REFERENCES iam.member (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX company_platform_company_idx ON crm.company_platform (company_id);
SELECT sys.attach_standard_triggers('crm.company_platform');
