ALTER TABLE bling_order_exports ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bling_order_exports ADD COLUMN next_attempt_at TEXT;
CREATE INDEX idx_bling_export_retry ON bling_order_exports(status,next_attempt_at) WHERE next_attempt_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS bling_api_rate_limit (
 id INTEGER PRIMARY KEY CHECK(id=1),
 next_at INTEGER NOT NULL DEFAULT 0,
 cooldown_until INTEGER NOT NULL DEFAULT 0
);
