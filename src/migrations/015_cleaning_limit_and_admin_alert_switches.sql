-- Optional: the server creates this table by itself at start-up (config/schema.bootstrap.js).
-- Run manually only if you prefer to manage the schema yourself.
CREATE TABLE IF NOT EXISTS admin_notification_prefs (
    admin_id INT NOT NULL,
    notif_type VARCHAR(50) NOT NULL,
    enabled TINYINT(1) NOT NULL DEFAULT 1,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (admin_id, notif_type)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Cleaning limit per day (only the Cleaning service is limited). Default 3 when the row is missing.
INSERT INTO site_settings (setting_key, setting_value) VALUES ('maintenance_cleaning_limit', '3')
ON DUPLICATE KEY UPDATE setting_key = setting_key;
