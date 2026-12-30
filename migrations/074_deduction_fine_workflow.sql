-- Monthly deductions & fines workflow: CEO/manager submit, HR approve/return, then payroll.

CREATE TABLE IF NOT EXISTS `deduction_fine_batches` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `payroll_month` varchar(7) NOT NULL,
  `department_name` varchar(191) NOT NULL,
  `status` varchar(32) NOT NULL DEFAULT 'Draft',
  `return_reason` varchar(500) DEFAULT NULL,
  `edited_by_hr` tinyint(1) NOT NULL DEFAULT 0,
  `submitted_by` varchar(64) DEFAULT NULL,
  `submitted_at` varchar(32) DEFAULT NULL,
  `decided_by` varchar(64) DEFAULT NULL,
  `decided_at` varchar(32) DEFAULT NULL,
  `processed_by` varchar(64) DEFAULT NULL,
  `processed_at` varchar(32) DEFAULT NULL,
  `updated_at` varchar(32) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_dfb_month_dept` (`payroll_month`, `department_name`),
  KEY `idx_dfb_month` (`payroll_month`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `deduction_fine_rows` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `batch_id` int(10) unsigned NOT NULL,
  `employee_id` varchar(64) NOT NULL,
  `break_exceed_ded` decimal(12,2) NOT NULL DEFAULT 0,
  `kpis_ded` decimal(12,2) NOT NULL DEFAULT 0,
  `fine` decimal(12,2) NOT NULL DEFAULT 0,
  `other_ded` decimal(12,2) NOT NULL DEFAULT 0,
  `note` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_dfr_batch_emp` (`batch_id`, `employee_id`),
  KEY `idx_dfr_employee` (`employee_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @col_break := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'monthly_payroll_adjustments'
    AND COLUMN_NAME = 'break_exceed_ded'
);
SET @sql_break := IF(
  @col_break = 0,
  'ALTER TABLE monthly_payroll_adjustments ADD COLUMN break_exceed_ded decimal(12,2) DEFAULT NULL AFTER medical_claims',
  'SELECT 1'
);
PREPARE stmt_break FROM @sql_break;
EXECUTE stmt_break;
DEALLOCATE PREPARE stmt_break;

SET @col_kpis := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'monthly_payroll_adjustments'
    AND COLUMN_NAME = 'kpis_ded'
);
SET @sql_kpis := IF(
  @col_kpis = 0,
  'ALTER TABLE monthly_payroll_adjustments ADD COLUMN kpis_ded decimal(12,2) DEFAULT NULL AFTER break_exceed_ded',
  'SELECT 1'
);
PREPARE stmt_kpis FROM @sql_kpis;
EXECUTE stmt_kpis;
DEALLOCATE PREPARE stmt_kpis;

SET @col_fine := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'monthly_payroll_adjustments'
    AND COLUMN_NAME = 'fine'
);
SET @sql_fine := IF(
  @col_fine = 0,
  'ALTER TABLE monthly_payroll_adjustments ADD COLUMN fine decimal(12,2) DEFAULT NULL AFTER kpis_ded',
  'SELECT 1'
);
PREPARE stmt_fine FROM @sql_fine;
EXECUTE stmt_fine;
DEALLOCATE PREPARE stmt_fine;

SET @col_other := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'monthly_payroll_adjustments'
    AND COLUMN_NAME = 'other_ded'
);
SET @sql_other := IF(
  @col_other = 0,
  'ALTER TABLE monthly_payroll_adjustments ADD COLUMN other_ded decimal(12,2) DEFAULT NULL AFTER fine',
  'SELECT 1'
);
PREPARE stmt_other FROM @sql_other;
EXECUTE stmt_other;
DEALLOCATE PREPARE stmt_other;
