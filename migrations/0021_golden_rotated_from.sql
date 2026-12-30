-- @skip_if_column leads.rotated_from
ALTER TABLE leads ADD COLUMN rotated_from TEXT;
CREATE INDEX IF NOT EXISTS idx_leads_rotated_from ON leads(tenant, rotated_from);
CREATE UNIQUE INDEX IF NOT EXISTS idx_golden_unsent_fbp
ON leads(tenant, fbp)
WHERE tenant = 'golden'
  AND length(fbp) >= 8
  AND COALESCE(lead_enviado, 0) = 0
  AND (lead_sent_at IS NULL OR lead_sent_at = '')
  AND COALESCE(purchase_enviado, 0) = 0
  AND UPPER(COALESCE(status, '')) NOT IN ('LEAD', 'PURCHASE');
CREATE UNIQUE INDEX IF NOT EXISTS idx_golden_unsent_rotated_from
ON leads(rotated_from)
WHERE tenant = 'golden'
  AND rotated_from IS NOT NULL
  AND rotated_from != ''
  AND COALESCE(lead_enviado, 0) = 0
  AND (lead_sent_at IS NULL OR lead_sent_at = '')
  AND COALESCE(purchase_enviado, 0) = 0
  AND UPPER(COALESCE(status, '')) NOT IN ('LEAD', 'PURCHASE');
