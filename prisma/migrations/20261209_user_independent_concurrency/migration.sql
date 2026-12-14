-- Per-user independent workflow concurrency limits (voiceConcurrency, concurrencyCap).
-- Additive & idempotent MySQL 8.0 DDL matching prisma/schema.prisma 1:1.
-- Existing rows are left intact (NULL = default 5 voice concurrency / default 10 cap).

-- 1. Add voiceConcurrency column to user_preferences if missing
SET @has_user_pref_voice_concurrency := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'user_preferences'
    AND COLUMN_NAME = 'voiceConcurrency'
);
SET @sql_add_user_pref_voice_concurrency := IF(
  @has_user_pref_voice_concurrency = 0,
  'ALTER TABLE `user_preferences` ADD COLUMN `voiceConcurrency` INT NULL',
  'SELECT 1'
);
PREPARE stmt_add_user_pref_voice_concurrency FROM @sql_add_user_pref_voice_concurrency;
EXECUTE stmt_add_user_pref_voice_concurrency;
DEALLOCATE PREPARE stmt_add_user_pref_voice_concurrency;

-- 2. Add concurrencyCap column to user_preferences if missing
SET @has_user_pref_concurrency_cap := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'user_preferences'
    AND COLUMN_NAME = 'concurrencyCap'
);
SET @sql_add_user_pref_concurrency_cap := IF(
  @has_user_pref_concurrency_cap = 0,
  'ALTER TABLE `user_preferences` ADD COLUMN `concurrencyCap` INT NULL',
  'SELECT 1'
);
PREPARE stmt_add_user_pref_concurrency_cap FROM @sql_add_user_pref_concurrency_cap;
EXECUTE stmt_add_user_pref_concurrency_cap;
DEALLOCATE PREPARE stmt_add_user_pref_concurrency_cap;
