-- Recruitment Post Builder: dynamic form fields, branding, resume match threshold.

SET @db := DATABASE();

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_openings' AND COLUMN_NAME = 'cover_image_url'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_openings ADD COLUMN cover_image_url varchar(500) DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_openings' AND COLUMN_NAME = 'brand_tagline'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_openings ADD COLUMN brand_tagline varchar(255) DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_openings' AND COLUMN_NAME = 'match_resume_threshold'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_openings ADD COLUMN match_resume_threshold int(11) NOT NULL DEFAULT 80',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_openings' AND COLUMN_NAME = 'form_fields_version'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_openings ADD COLUMN form_fields_version int(11) NOT NULL DEFAULT 1',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_applications' AND COLUMN_NAME = 'answers_json'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_applications ADD COLUMN answers_json mediumtext DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_applications' AND COLUMN_NAME = 'resume_match_score'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_applications ADD COLUMN resume_match_score int(11) DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_applications' AND COLUMN_NAME = 'resume_title_snippet'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_applications ADD COLUMN resume_title_snippet varchar(255) DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS `job_form_fields` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `job_id` int(11) NOT NULL,
  `field_key` varchar(80) NOT NULL,
  `label` varchar(255) NOT NULL,
  `field_type` varchar(40) NOT NULL DEFAULT 'short_text',
  `required` tinyint(1) NOT NULL DEFAULT 0,
  `sort_order` int(11) NOT NULL DEFAULT 0,
  `is_system` tinyint(1) NOT NULL DEFAULT 0,
  `options_json` text DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `updated_at` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_job_form_fields_job_key` (`job_id`, `field_key`),
  KEY `idx_job_form_fields_job` (`job_id`, `sort_order`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;
