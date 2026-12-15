-- Developer role + developer console tables.
-- The server applies all of this automatically at start (config/developer.schema.js);
-- this file is only for running it by hand.

ALTER TABLE admins
  MODIFY COLUMN role ENUM('developer','super_admin','admin')
  CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL;

CREATE TABLE IF NOT EXISTS maintenance_windows (
  id INT AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(160) NOT NULL,
  message TEXT NULL,
  starts_at_ms BIGINT NOT NULL,
  ends_at_ms BIGINT NULL,
  announce_from_ms BIGINT NULL,
  targets VARCHAR(100) NOT NULL DEFAULT 'admin,tenant,guest,website',
  mode ENUM('block','banner') NOT NULL DEFAULT 'block',
  status ENUM('scheduled','ended','cancelled') NOT NULL DEFAULT 'scheduled',
  ended_at_ms BIGINT NULL,
  created_by INT NULL,
  created_by_name VARCHAR(120) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_mw_status (status, starts_at_ms)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS developer_audit (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  admin_id INT NULL,
  admin_name VARCHAR(120) NULL,
  action VARCHAR(60) NOT NULL,
  target VARCHAR(190) NULL,
  detail TEXT NULL,
  ip_address VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_da_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS system_env_overrides (
  env_key VARCHAR(80) NOT NULL PRIMARY KEY,
  value_enc MEDIUMTEXT NOT NULL,
  is_secret TINYINT(1) NOT NULL DEFAULT 0,
  updated_by INT NULL,
  updated_by_name VARCHAR(120) NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Make an existing account the developer (replace the e-mail):
-- UPDATE admins SET role = 'developer' WHERE email = 'you@example.com';
