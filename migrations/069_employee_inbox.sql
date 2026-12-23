-- Employee inbox messages, including HR document reminders.

CREATE TABLE IF NOT EXISTS `hrm_employee_inbox` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `employee_id` int(11) NOT NULL,
  `kind` varchar(40) NOT NULL DEFAULT 'notice',
  `title` varchar(180) NOT NULL,
  `body` varchar(1000) NOT NULL,
  `link_path` varchar(255) DEFAULT NULL,
  `source_id` int(10) unsigned DEFAULT NULL,
  `read_at` timestamp NULL DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`id`),
  KEY `idx_hrm_emp_inbox_emp` (`employee_id`, `created_at`),
  KEY `idx_hrm_emp_inbox_source` (`employee_id`, `kind`, `source_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
