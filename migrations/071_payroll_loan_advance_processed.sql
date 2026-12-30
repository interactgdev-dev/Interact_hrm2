-- Current-month loan/advance rows released to Monthly Payroll after Reports → Process.

CREATE TABLE IF NOT EXISTS `payroll_loan_advance_processed` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `payroll_month` varchar(7) NOT NULL,
  `employee_id` varchar(64) NOT NULL,
  `item_type` varchar(16) NOT NULL,
  `processed_at` varchar(32) NOT NULL,
  `processed_by` varchar(64) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_pla_processed` (`payroll_month`, `employee_id`, `item_type`),
  KEY `idx_pla_processed_month` (`payroll_month`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
