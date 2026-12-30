-- Monthly commissions & incentives workflow: CEO/manager submit, HR approve/return, then payroll.

CREATE TABLE IF NOT EXISTS `commission_incentive_batches` (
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
  UNIQUE KEY `uniq_cib_month_dept` (`payroll_month`, `department_name`),
  KEY `idx_cib_month` (`payroll_month`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `commission_incentive_rows` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `batch_id` int(10) unsigned NOT NULL,
  `employee_id` varchar(64) NOT NULL,
  `kpi_add` decimal(12,2) NOT NULL DEFAULT 0,
  `sales_commission` decimal(12,2) NOT NULL DEFAULT 0,
  `existing_client_incentive` decimal(12,2) NOT NULL DEFAULT 0,
  `trainer_incentive` decimal(12,2) NOT NULL DEFAULT 0,
  `closer_commission` decimal(12,2) NOT NULL DEFAULT 0,
  `floor_incentive` decimal(12,2) NOT NULL DEFAULT 0,
  `note` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_cir_batch_emp` (`batch_id`, `employee_id`),
  KEY `idx_cir_employee` (`employee_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @col_closer := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'employee_commissions'
    AND COLUMN_NAME = 'closer_commission'
);

SET @sql_closer := IF(
  @col_closer = 0,
  'ALTER TABLE employee_commissions ADD COLUMN closer_commission decimal(10,2) DEFAULT 0.00 AFTER commission',
  'SELECT 1'
);

PREPARE stmt_closer FROM @sql_closer;
EXECUTE stmt_closer;
DEALLOCATE PREPARE stmt_closer;
