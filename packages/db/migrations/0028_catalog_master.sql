-- 0028_catalog_master
-- Hoosier PSA holds the master product catalog (decided 2026-12-04). This adds what the ConnectWise
-- catalog carries that the first catalog tables did not, and lets a subcategory name repeat under
-- different categories ("Cable" sits under several).

ALTER TABLE catalog.product_category DROP CONSTRAINT product_category_name_key;
ALTER TABLE catalog.product_category
  ADD CONSTRAINT product_category_parent_name_key UNIQUE NULLS NOT DISTINCT (parent_id, name),
  ADD COLUMN legacy_cw_category_id    integer UNIQUE,
  ADD COLUMN legacy_cw_subcategory_id integer UNIQUE;
-- 0003 did not attach these to categories.
SELECT sys.attach_standard_triggers('catalog.product_category');

ALTER TABLE catalog.product
  DROP CONSTRAINT product_kind_check,
  ADD CONSTRAINT product_kind_check
    CHECK (kind IN ('inventory', 'non_inventory', 'service', 'agreement', 'other_charge', 'bundle')),
  ADD COLUMN manufacturer         text,
  ADD COLUMN vendor_sku           text,
  ADD COLUMN customer_description text,
  ADD COLUMN notes                text,
  ADD COLUMN is_serialized        boolean NOT NULL DEFAULT false,
  ADD COLUMN is_drop_ship         boolean NOT NULL DEFAULT false,
  ADD COLUMN is_special_order     boolean NOT NULL DEFAULT false,
  ADD COLUMN is_phase_product     boolean NOT NULL DEFAULT false,
  ADD COLUMN min_stock_level      numeric(12,3) CHECK (min_stock_level >= 0),
  ADD COLUMN reorder_level        numeric(12,3) CHECK (reorder_level >= 0),
  ADD COLUMN price_method         text
    CHECK (price_method IN ('fixed_fee', 'time_and_materials', 'not_to_exceed'));
CREATE INDEX product_vendor_idx ON catalog.product (vendor_company_id);
CREATE INDEX product_mpn_idx ON catalog.product (lower(manufacturer_part_number));
