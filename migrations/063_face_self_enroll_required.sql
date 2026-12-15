-- Employees flagged for post clock-in self face enrollment (save photos only; admin activates).
SET @col_exists := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'hrm_employees'
    AND COLUMN_NAME = 'face_self_enroll_required'
);

SET @sql_add := IF(
  @col_exists = 0,
  'ALTER TABLE hrm_employees ADD COLUMN face_self_enroll_required TINYINT(1) NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt_add FROM @sql_add;
EXECUTE stmt_add;
DEALLOCATE PREPARE stmt_add;
