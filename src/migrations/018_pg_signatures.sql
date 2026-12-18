-- Default owner / manager signature per PG (printed on tenant agreement + payment receipt PDFs).
-- Also created automatically at server start (config/receipts.stories.schema.js); run this only if you prefer a manual migration.
CREATE TABLE IF NOT EXISTS pg_signatures (
    pg_id INT NOT NULL PRIMARY KEY,
    signature_b64 MEDIUMTEXT NOT NULL,
    updated_by INT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
