ALTER TABLE bling_order_exports ADD COLUMN tracking_checked_at TEXT;
ALTER TABLE bling_order_exports ADD COLUMN tracking_next_check_at TEXT;
ALTER TABLE bling_order_exports ADD COLUMN tracking_error TEXT;
CREATE INDEX idx_bling_tracking_due ON bling_order_exports(status,tracking_next_check_at);
