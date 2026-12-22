-- Ensure Guard policy keyword settings exist (Words list).
-- App also merges CORE_KEYWORD_VARIANTS at read-time; this seeds an empty DB.
INSERT INTO hrm_admin_settings (setting_key, setting_value)
VALUES (
  'guard_keyword_watch_enabled',
  'true'
)
ON DUPLICATE KEY UPDATE setting_key = setting_key;

INSERT INTO hrm_admin_settings (setting_key, setting_value)
VALUES (
  'guard_keyword_watch_dedup_minutes',
  '10'
)
ON DUPLICATE KEY UPDATE setting_key = setting_key;
