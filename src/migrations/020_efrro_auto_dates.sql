-- e-FRRO validity read automatically from the approved document.
-- The server adds these on start-up too (config/schema.bootstrap.js).
ALTER TABLE tenant_documents
  ADD COLUMN efrro_scan_status VARCHAR(20) NULL,
  ADD COLUMN efrro_detected_from DATE NULL,
  ADD COLUMN efrro_detected_till DATE NULL,
  ADD COLUMN efrro_scan_note VARCHAR(500) NULL,
  ADD COLUMN efrro_scanned_at DATETIME NULL;
