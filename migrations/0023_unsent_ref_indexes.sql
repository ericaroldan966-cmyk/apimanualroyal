CREATE INDEX IF NOT EXISTS idx_leads_rotated_from ON leads(tenant, rotated_from);
CREATE TRIGGER IF NOT EXISTS trg_unsent_fbp_insert
BEFORE INSERT ON leads
WHEN length(COALESCE(NEW.fbp, '')) >= 8
  AND COALESCE(NEW.lead_enviado, 0) = 0
  AND (NEW.lead_sent_at IS NULL OR NEW.lead_sent_at = '')
  AND COALESCE(NEW.purchase_enviado, 0) = 0
  AND UPPER(COALESCE(NEW.status, '')) NOT IN ('LEAD', 'PURCHASE')
  AND EXISTS (
    SELECT 1 FROM leads
    WHERE tenant = NEW.tenant
      AND fbp = NEW.fbp
      AND length(fbp) >= 8
      AND COALESCE(lead_enviado, 0) = 0
      AND (lead_sent_at IS NULL OR lead_sent_at = '')
      AND COALESCE(purchase_enviado, 0) = 0
      AND UPPER(COALESCE(status, '')) NOT IN ('LEAD', 'PURCHASE')
  )
BEGIN
  SELECT RAISE(ABORT, 'UNIQUE constraint failed: idx_unsent_fbp');
END;
CREATE TRIGGER IF NOT EXISTS trg_unsent_fbp_update
BEFORE UPDATE ON leads
WHEN length(COALESCE(NEW.fbp, '')) >= 8
  AND COALESCE(NEW.lead_enviado, 0) = 0
  AND (NEW.lead_sent_at IS NULL OR NEW.lead_sent_at = '')
  AND COALESCE(NEW.purchase_enviado, 0) = 0
  AND UPPER(COALESCE(NEW.status, '')) NOT IN ('LEAD', 'PURCHASE')
  AND NOT (
    COALESCE(OLD.tenant, '') = COALESCE(NEW.tenant, '')
    AND COALESCE(OLD.fbp, '') = COALESCE(NEW.fbp, '')
    AND COALESCE(OLD.lead_enviado, 0) = 0
    AND (OLD.lead_sent_at IS NULL OR OLD.lead_sent_at = '')
    AND COALESCE(OLD.purchase_enviado, 0) = 0
    AND UPPER(COALESCE(OLD.status, '')) NOT IN ('LEAD', 'PURCHASE')
  )
  AND EXISTS (
    SELECT 1 FROM leads
    WHERE tenant = NEW.tenant
      AND fbp = NEW.fbp
      AND rowid != NEW.rowid
      AND length(fbp) >= 8
      AND COALESCE(lead_enviado, 0) = 0
      AND (lead_sent_at IS NULL OR lead_sent_at = '')
      AND COALESCE(purchase_enviado, 0) = 0
      AND UPPER(COALESCE(status, '')) NOT IN ('LEAD', 'PURCHASE')
  )
BEGIN
  SELECT RAISE(ABORT, 'UNIQUE constraint failed: idx_unsent_fbp');
END;
CREATE TRIGGER IF NOT EXISTS trg_unsent_rotated_from_insert
BEFORE INSERT ON leads
WHEN NEW.rotated_from IS NOT NULL
  AND NEW.rotated_from != ''
  AND COALESCE(NEW.lead_enviado, 0) = 0
  AND (NEW.lead_sent_at IS NULL OR NEW.lead_sent_at = '')
  AND COALESCE(NEW.purchase_enviado, 0) = 0
  AND UPPER(COALESCE(NEW.status, '')) NOT IN ('LEAD', 'PURCHASE')
  AND EXISTS (
    SELECT 1 FROM leads
    WHERE tenant = NEW.tenant
      AND rotated_from = NEW.rotated_from
      AND COALESCE(lead_enviado, 0) = 0
      AND (lead_sent_at IS NULL OR lead_sent_at = '')
      AND COALESCE(purchase_enviado, 0) = 0
      AND UPPER(COALESCE(status, '')) NOT IN ('LEAD', 'PURCHASE')
  )
BEGIN
  SELECT RAISE(ABORT, 'UNIQUE constraint failed: idx_unsent_rotated_from');
END;
