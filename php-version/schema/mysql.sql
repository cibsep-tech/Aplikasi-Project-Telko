CREATE TABLE IF NOT EXISTS regionals (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  type VARCHAR(30) NOT NULL DEFAULT 'regional',
  cost_center VARCHAR(60) NULL,
  address TEXT NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at VARCHAR(40) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(100) NOT NULL UNIQUE,
  name VARCHAR(150) NOT NULL,
  email VARCHAR(180) NULL,
  role VARCHAR(30) NOT NULL DEFAULT 'regional',
  regional_id INT UNSIGNED NULL,
  title VARCHAR(150) NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  password_hash VARCHAR(255) NOT NULL,
  created_at VARCHAR(40) NULL,
  menu_access TEXT NULL,
  employee_code VARCHAR(50) NULL,
  CONSTRAINT fk_users_region FOREIGN KEY (regional_id) REFERENCES regionals(id),
  INDEX idx_user_employee (employee_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sessions (
  token CHAR(64) NOT NULL PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  created_at VARCHAR(40) NULL,
  expires_at VARCHAR(40) NOT NULL,
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  INDEX idx_sessions_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS login_attempts (
  ip VARCHAR(80) NOT NULL,
  username VARCHAR(100) NOT NULL,
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  locked_until VARCHAR(40) NULL,
  PRIMARY KEY (ip, username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS accounts (
  code VARCHAR(50) NOT NULL PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  header VARCHAR(50) NULL,
  nature VARCHAR(50) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS approval_steps (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  regional_id INT UNSIGNED NOT NULL,
  level INT NOT NULL,
  title VARCHAR(255) NOT NULL,
  role VARCHAR(30) NOT NULL DEFAULT 'approver',
  user_id INT UNSIGNED NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  employee_code VARCHAR(50) NULL,
  approver_name VARCHAR(150) NULL,
  CONSTRAINT fk_steps_region FOREIGN KEY (regional_id) REFERENCES regionals(id) ON DELETE CASCADE,
  CONSTRAINT fk_steps_user FOREIGN KEY (user_id) REFERENCES users(id),
  INDEX idx_steps_region (regional_id, level)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS submissions (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  number VARCHAR(80) NOT NULL UNIQUE,
  regional_id INT UNSIGNED NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  period VARCHAR(7) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  saldo_awal DECIMAL(18,2) NOT NULL DEFAULT 0,
  total_amount DECIMAL(18,2) NOT NULL DEFAULT 0,
  requested_amount DECIMAL(18,2) NOT NULL DEFAULT 0,
  approved_amount DECIMAL(18,2) NOT NULL DEFAULT 0,
  note TEXT NULL,
  submitted_at VARCHAR(40) NULL,
  decided_at VARCHAR(40) NULL,
  created_at VARCHAR(40) NULL,
  updated_at VARCHAR(40) NULL,
  CONSTRAINT fk_submissions_region FOREIGN KEY (regional_id) REFERENCES regionals(id),
  CONSTRAINT fk_submissions_user FOREIGN KEY (user_id) REFERENCES users(id),
  INDEX idx_submissions_region (regional_id, period)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS submission_items (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  submission_id INT UNSIGNED NOT NULL,
  line_no INT NOT NULL,
  uraian TEXT NOT NULL,
  account_code VARCHAR(50) NULL,
  keterangan TEXT NULL,
  week1 DECIMAL(18,2) NOT NULL DEFAULT 0,
  week2 DECIMAL(18,2) NOT NULL DEFAULT 0,
  week3 DECIMAL(18,2) NOT NULL DEFAULT 0,
  week4 DECIMAL(18,2) NOT NULL DEFAULT 0,
  CONSTRAINT fk_items_submission FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE,
  INDEX idx_items_submission (submission_id, line_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS submission_approvals (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  submission_id INT UNSIGNED NOT NULL,
  level INT NOT NULL,
  title VARCHAR(255) NOT NULL,
  role VARCHAR(30) NOT NULL DEFAULT 'approver',
  approver_user_id INT UNSIGNED NULL,
  approver_name VARCHAR(150) NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  note TEXT NULL,
  acted_at VARCHAR(40) NULL,
  approver_employee_code VARCHAR(50) NULL,
  CONSTRAINT fk_approvals_submission FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE,
  CONSTRAINT fk_approvals_user FOREIGN KEY (approver_user_id) REFERENCES users(id),
  INDEX idx_approvals_submission (submission_id, level)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS journals (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  regional_id INT UNSIGNED NOT NULL,
  journal_no VARCHAR(80) NULL,
  date VARCHAR(10) NOT NULL,
  account_code VARCHAR(50) NULL,
  uraian TEXT NOT NULL,
  keterangan TEXT NULL,
  pemberi VARCHAR(180) NULL,
  penerima VARCHAR(180) NULL,
  employee_code VARCHAR(50) NULL,
  project_code VARCHAR(100) NULL,
  project_name TEXT NULL,
  po_number VARCHAR(120) NULL,
  method VARCHAR(40) NULL,
  flow VARCHAR(20) NOT NULL DEFAULT 'credit',
  debit DECIMAL(18,2) NOT NULL DEFAULT 0,
  credit DECIMAL(18,2) NOT NULL DEFAULT 0,
  created_by INT UNSIGNED NULL,
  created_at VARCHAR(40) NULL,
  nota_name VARCHAR(255) NULL,
  nota_path VARCHAR(255) NULL,
  nota_mime VARCHAR(100) NULL,
  nota_size INT UNSIGNED NULL,
  nota_drive_url VARCHAR(600) NULL,
  CONSTRAINT fk_journals_region FOREIGN KEY (regional_id) REFERENCES regionals(id),
  CONSTRAINT fk_journals_user FOREIGN KEY (created_by) REFERENCES users(id),
  INDEX idx_journals_region_date (regional_id, date),
  INDEX idx_journals_account (account_code),
  INDEX idx_journals_employee (employee_code),
  INDEX idx_journals_project (project_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS employees (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(50) NULL,
  name VARCHAR(180) NOT NULL,
  category VARCHAR(150) NULL,
  position VARCHAR(180) NULL,
  phone VARCHAR(60) NULL,
  INDEX idx_employees_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS projects (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(100) NULL,
  type VARCHAR(120) NULL,
  regional VARCHAR(120) NULL,
  year VARCHAR(10) NULL,
  site TEXT NULL,
  site_id VARCHAR(150) NULL,
  operator VARCHAR(150) NULL,
  po_number VARCHAR(120) NULL,
  purchase_name TEXT NULL,
  amount DECIMAL(18,2) NULL,
  status VARCHAR(100) NULL,
  INDEX idx_projects_code (code),
  INDEX idx_projects_region (regional)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS settings (
  `key` VARCHAR(100) NOT NULL PRIMARY KEY,
  value TEXT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_log (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NULL,
  user_name VARCHAR(150) NULL,
  action VARCHAR(50) NULL,
  entity VARCHAR(80) NULL,
  entity_id VARCHAR(100) NULL,
  detail TEXT NULL,
  created_at VARCHAR(40) NULL,
  INDEX idx_audit_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS journal_imports (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  filename VARCHAR(255) NOT NULL,
  stored_name VARCHAR(255) NOT NULL,
  size INT UNSIGNED NOT NULL DEFAULT 0,
  total_rows INT UNSIGNED NOT NULL DEFAULT 0,
  imported_rows INT UNSIGNED NOT NULL DEFAULT 0,
  regional_id INT UNSIGNED NULL,
  created_by INT UNSIGNED NULL,
  created_at VARCHAR(40) NULL,
  last_imported_at VARCHAR(40) NULL,
  sheet_name VARCHAR(150) NULL,
  INDEX idx_imports_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
