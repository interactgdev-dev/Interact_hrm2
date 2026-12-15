-- Google Form link per job (public apply without exposing HRM URL) + sync keys.

SET @db := DATABASE();

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_openings' AND COLUMN_NAME = 'google_form_id'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_openings ADD COLUMN google_form_id varchar(128) DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_openings' AND COLUMN_NAME = 'google_form_url'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_openings ADD COLUMN google_form_url varchar(500) DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_openings' AND COLUMN_NAME = 'google_form_edit_url'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_openings ADD COLUMN google_form_edit_url varchar(500) DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_openings' AND COLUMN_NAME = 'google_last_sync_at'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_openings ADD COLUMN google_last_sync_at datetime DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_applications' AND COLUMN_NAME = 'external_response_id'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_applications ADD COLUMN external_response_id varchar(128) DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_applications' AND COLUMN_NAME = 'resume_url'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_applications ADD COLUMN resume_url varchar(500) DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_applications' AND INDEX_NAME = 'uq_job_applications_external'
);
SET @sql := IF(@idx = 0,
  'CREATE UNIQUE INDEX uq_job_applications_external ON job_applications (job_id, external_response_id)',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
