CREATE INDEX IF NOT EXISTS idx_leads_rotated_from ON leads(tenant, rotated_from);
CREATE INDEX IF NOT EXISTS idx_golden_leads_fbp ON leads(tenant, fbp);
CREATE UNIQUE INDEX IF NOT EXISTS idx_golden_unsent_rotated_from
ON leads(rotated_from)
WHERE tenant = 'golden'
  AND rotated_from IS NOT NULL
  AND rotated_from != ''
  AND COALESCE(lead_enviado, 0) = 0
  AND (lead_sent_at IS NULL OR lead_sent_at = '')
  AND COALESCE(purchase_enviado, 0) = 0
  AND UPPER(COALESCE(status, '')) NOT IN ('LEAD', 'PURCHASE');
CREATE TRIGGER IF NOT EXISTS trg_golden_unsent_fbp_insert
BEFORE INSERT ON leads
WHEN NEW.tenant = 'golden'
  AND length(COALESCE(NEW.fbp, '')) >= 8
  AND COALESCE(NEW.lead_enviado, 0) = 0
  AND (NEW.lead_sent_at IS NULL OR NEW.lead_sent_at = '')
  AND COALESCE(NEW.purchase_enviado, 0) = 0
  AND UPPER(COALESCE(NEW.status, '')) NOT IN ('LEAD', 'PURCHASE')
  AND EXISTS (
    SELECT 1 FROM leads
    WHERE tenant = 'golden'
      AND fbp = NEW.fbp
      AND length(fbp) >= 8
      AND COALESCE(lead_enviado, 0) = 0
      AND (lead_sent_at IS NULL OR lead_sent_at = '')
      AND COALESCE(purchase_enviado, 0) = 0
      AND UPPER(COALESCE(status, '')) NOT IN ('LEAD', 'PURCHASE')
  )
BEGIN
  SELECT RAISE(ABORT, 'UNIQUE constraint failed: idx_golden_unsent_fbp');
END;
CREATE TRIGGER IF NOT EXISTS trg_golden_unsent_fbp_update
BEFORE UPDATE ON leads
WHEN NEW.tenant = 'golden'
  AND length(COALESCE(NEW.fbp, '')) >= 8
  AND COALESCE(NEW.lead_enviado, 0) = 0
  AND (NEW.lead_sent_at IS NULL OR NEW.lead_sent_at = '')
  AND COALESCE(NEW.purchase_enviado, 0) = 0
  AND UPPER(COALESCE(NEW.status, '')) NOT IN ('LEAD', 'PURCHASE')
  AND NOT (
    OLD.tenant = 'golden'
    AND COALESCE(OLD.fbp, '') = COALESCE(NEW.fbp, '')
    AND COALESCE(OLD.lead_enviado, 0) = 0
    AND (OLD.lead_sent_at IS NULL OR OLD.lead_sent_at = '')
    AND COALESCE(OLD.purchase_enviado, 0) = 0
    AND UPPER(COALESCE(OLD.status, '')) NOT IN ('LEAD', 'PURCHASE')
  )
  AND EXISTS (
    SELECT 1 FROM leads
    WHERE tenant = 'golden'
      AND fbp = NEW.fbp
      AND rowid != NEW.rowid
      AND length(fbp) >= 8
      AND COALESCE(lead_enviado, 0) = 0
      AND (lead_sent_at IS NULL OR lead_sent_at = '')
      AND COALESCE(purchase_enviado, 0) = 0
      AND UPPER(COALESCE(status, '')) NOT IN ('LEAD', 'PURCHASE')
  )
BEGIN
  SELECT RAISE(ABORT, 'UNIQUE constraint failed: idx_golden_unsent_fbp');
END;
