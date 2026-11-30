-- 0027_member_view
-- Each person's own version of a table: which columns they show and how it is sorted. One row per member and
-- screen. These are personal display settings, not business records, so they are not audited.

CREATE TABLE iam.member_view (
  member_id  bigint NOT NULL REFERENCES iam.member (id) ON DELETE CASCADE,
  view_key   text   NOT NULL CHECK (view_key ~ '^[a-z0-9._-]{1,60}$'),
  columns    text[],                                  -- null = the standard columns
  sort       text,
  dir        text CHECK (dir IN ('asc', 'desc')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (member_id, view_key)
);
