-- Policy restricted tickets: same employee + same match may fire again after 10 min
-- (was often seeded/saved as 60). Different words were never blocked by this window.
UPDATE hrm_admin_settings
SET setting_value = '10'
WHERE setting_key = 'guard_keyword_watch_dedup_minutes';

INSERT INTO hrm_admin_settings (setting_key, setting_value)
SELECT 'guard_keyword_watch_dedup_minutes', '10'
WHERE NOT EXISTS (
  SELECT 1 FROM hrm_admin_settings WHERE setting_key = 'guard_keyword_watch_dedup_minutes'
);
