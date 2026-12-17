-- 0037_sales_pipelines
-- More than one sales pipeline (for example commercial, grant-funded and service renewals). A pipeline is an ordered
-- set of stages that ends in its own Won and Lost stage; an opportunity belongs to a pipeline through its stage.
-- Everything that exists today becomes the default pipeline, called "Sales".

CREATE TABLE sales.pipeline (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        citext NOT NULL UNIQUE CHECK (length(btrim(name::text)) BETWEEN 1 AND 100),
  sort_order  integer NOT NULL DEFAULT 100,
  is_default  boolean NOT NULL DEFAULT false,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX pipeline_one_default_uq ON sales.pipeline ((is_default)) WHERE is_default;
SELECT sys.attach_standard_triggers('sales.pipeline');

INSERT INTO sales.pipeline (name, sort_order, is_default) VALUES ('Sales', 10, true);

ALTER TABLE sales.stage ADD COLUMN pipeline_id bigint REFERENCES sales.pipeline (id);
UPDATE sales.stage SET pipeline_id = (SELECT id FROM sales.pipeline WHERE is_default);
ALTER TABLE sales.stage ALTER COLUMN pipeline_id SET NOT NULL;
-- Stages added by the importer or by older code land in the default pipeline.
DO $$
BEGIN
  EXECUTE format('ALTER TABLE sales.stage ALTER COLUMN pipeline_id SET DEFAULT %s',
                 (SELECT id FROM sales.pipeline WHERE is_default));
END $$;

-- A stage name only has to be unique inside its pipeline.
ALTER TABLE sales.stage DROP CONSTRAINT stage_name_key;
ALTER TABLE sales.stage ADD CONSTRAINT stage_pipeline_name_key UNIQUE (pipeline_id, name);
CREATE INDEX stage_pipeline_idx ON sales.stage (pipeline_id, sort_order);
