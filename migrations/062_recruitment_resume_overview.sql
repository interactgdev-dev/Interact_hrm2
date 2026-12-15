-- Resume overview snippets for inbox About/Skills column + rejection highlight.

SET @db := DATABASE();

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_applications' AND COLUMN_NAME = 'resume_about'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_applications ADD COLUMN resume_about mediumtext DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_applications' AND COLUMN_NAME = 'resume_skills'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_applications ADD COLUMN resume_skills mediumtext DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'job_applications' AND COLUMN_NAME = 'match_highlight'
);
SET @sql := IF(@col = 0,
  'ALTER TABLE job_applications ADD COLUMN match_highlight mediumtext DEFAULT NULL',
  'SELECT 1');
PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
