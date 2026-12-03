-- One row per WhatsApp button click, so people who come back are counted again.
CREATE TABLE IF NOT EXISTS lead_clicks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant TEXT NOT NULL DEFAULT 'royal',
  ref TEXT NOT NULL,
  clicked_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lead_clicks_tenant_time ON lead_clicks(tenant, clicked_at);
CREATE INDEX IF NOT EXISTS idx_lead_clicks_ref ON lead_clicks(ref, id);
INSERT INTO lead_clicks (tenant, ref, clicked_at)
SELECT tenant, ref, COALESCE(lead_sent_at, created_at)
FROM leads
WHERE (lead_sent_at IS NOT NULL OR lead_enviado = 1)
  AND NOT EXISTS (SELECT 1 FROM lead_clicks c WHERE c.ref = leads.ref);
