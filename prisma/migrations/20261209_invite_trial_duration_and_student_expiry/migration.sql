-- Invite trial duration (trialDurationHours) and per-student access expiry (accessExpiresAt / expiresAt).
-- Additive & idempotent MySQL 8.0 DDL matching prisma/schema.prisma 1:1.
-- Existing rows are left intact (NULL = permanent access / default permanent invite).

-- 1. Add accessExpiresAt column to user if missing
SET @has_user_access_expires_at := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'user'
    AND COLUMN_NAME = 'accessExpiresAt'
);
SET @sql_add_user_access_expires_at := IF(
  @has_user_access_expires_at = 0,
  'ALTER TABLE `user` ADD COLUMN `accessExpiresAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt_add_user_access_expires_at FROM @sql_add_user_access_expires_at;
EXECUTE stmt_add_user_access_expires_at;
DEALLOCATE PREPARE stmt_add_user_access_expires_at;

-- 2. Add trialDurationHours column to platform_access_invite_codes if missing
SET @has_invite_trial_duration_hours := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'platform_access_invite_codes'
    AND COLUMN_NAME = 'trialDurationHours'
);
SET @sql_add_invite_trial_duration_hours := IF(
  @has_invite_trial_duration_hours = 0,
  'ALTER TABLE `platform_access_invite_codes` ADD COLUMN `trialDurationHours` INT NULL',
  'SELECT 1'
);
PREPARE stmt_add_invite_trial_duration_hours FROM @sql_add_invite_trial_duration_hours;
EXECUTE stmt_add_invite_trial_duration_hours;
DEALLOCATE PREPARE stmt_add_invite_trial_duration_hours;

-- 3. Add expiresAt column to platform_access_invite_redemptions if missing
SET @has_redemption_expires_at := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'platform_access_invite_redemptions'
    AND COLUMN_NAME = 'expiresAt'
);
SET @sql_add_redemption_expires_at := IF(
  @has_redemption_expires_at = 0,
  'ALTER TABLE `platform_access_invite_redemptions` ADD COLUMN `expiresAt` DATETIME(3) NULL',
  'SELECT 1'
);
PREPARE stmt_add_redemption_expires_at FROM @sql_add_redemption_expires_at;
EXECUTE stmt_add_redemption_expires_at;
DEALLOCATE PREPARE stmt_add_redemption_expires_at;
