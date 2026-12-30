-- Alerts for Tungsten punches made while clocked in without a marked break.

CREATE TABLE IF NOT EXISTS `tungsten_break_alerts` (
  `id` int(10) unsigned NOT NULL AUTO_INCREMENT,
  `alert_key` varchar(100) NOT NULL,
  `employee_id` varchar(64) NOT NULL,
  `department_name` varchar(191) DEFAULT NULL,
  `punch_at` varchar(32) NOT NULL,
  `details` text NOT NULL,
  `created_at` varchar(32) NOT NULL,
  `updated_at` varchar(32) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_tba_alert_key` (`alert_key`),
  KEY `idx_tba_punch_at` (`punch_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `tungsten_break_alert_state` (
  `state_key` varchar(40) NOT NULL,
  `state_value` varchar(64) NOT NULL,
  PRIMARY KEY (`state_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
