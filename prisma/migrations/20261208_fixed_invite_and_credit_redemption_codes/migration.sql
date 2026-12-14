-- Fixed-owner invite codes, multi-use invite redemptions, and credit redemption codes.
-- Additive & idempotent MySQL 8.0 DDL + backfill matching prisma/schema.prisma 1:1.

-- 1. Add fixedOwnerUserId column & unique index to platform_access_invite_codes
-- (preserving historical nullable unique redeemedByUserId as-is)
SET @has_fixed_owner_user_id := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'platform_access_invite_codes'
    AND COLUMN_NAME = 'fixedOwnerUserId'
);
SET @sql_add_fixed_owner_user_id := IF(
  @has_fixed_owner_user_id = 0,
  'ALTER TABLE `platform_access_invite_codes` ADD COLUMN `fixedOwnerUserId` VARCHAR(191) NULL AFTER `issuerUserId`',
  'SELECT 1'
);
PREPARE stmt_add_fixed_owner_user_id FROM @sql_add_fixed_owner_user_id;
EXECUTE stmt_add_fixed_owner_user_id;
DEALLOCATE PREPARE stmt_add_fixed_owner_user_id;

SET @has_fixed_owner_user_id_key := (
  SELECT COUNT(*) FROM INFORMATION_SCHEMA.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'platform_access_invite_codes'
    AND INDEX_NAME = 'platform_access_invite_codes_fixedOwnerUserId_key'
);
SET @sql_add_fixed_owner_user_id_key := IF(
  @has_fixed_owner_user_id_key = 0,
  'CREATE UNIQUE INDEX `platform_access_invite_codes_fixedOwnerUserId_key` ON `platform_access_invite_codes`(`fixedOwnerUserId`)',
  'SELECT 1'
);
PREPARE stmt_add_fixed_owner_user_id_key FROM @sql_add_fixed_owner_user_id_key;
EXECUTE stmt_add_fixed_owner_user_id_key;
DEALLOCATE PREPARE stmt_add_fixed_owner_user_id_key;

-- 2. CreateTable: platform_access_invite_redemptions
CREATE TABLE IF NOT EXISTS `platform_access_invite_redemptions` (
    `id` VARCHAR(191) NOT NULL,
    `codeId` VARCHAR(191) NOT NULL,
    `code` VARCHAR(32) NOT NULL,
    `issuerType` VARCHAR(24) NOT NULL DEFAULT 'platform',
    `issuerUserId` VARCHAR(191) NULL,
    `redeemedByUserId` VARCHAR(191) NOT NULL,
    `bonusPoints` INTEGER NOT NULL DEFAULT 0,
    `redeemedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `platform_access_invite_redemptions_redeemedByUserId_key`(`redeemedByUserId`),
    INDEX `platform_access_invite_redemptions_codeId_redeemedAt_idx`(`codeId`, `redeemedAt`),
    INDEX `platform_access_invite_redemptions_issuerUserId_redeemedAt_idx`(`issuerUserId`, `redeemedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 3. CreateTable: credit_redemption_codes
CREATE TABLE IF NOT EXISTS `credit_redemption_codes` (
    `id` VARCHAR(191) NOT NULL,
    `code` VARCHAR(32) NOT NULL,
    `label` VARCHAR(120) NULL,
    `points` INTEGER NOT NULL,
    `maxUses` INTEGER NOT NULL DEFAULT 1,
    `usedCount` INTEGER NOT NULL DEFAULT 0,
    `maxUsesPerUser` INTEGER NOT NULL DEFAULT 1,
    `status` VARCHAR(24) NOT NULL DEFAULT 'active',
    `expiresAt` DATETIME(3) NULL,
    `createdByUserId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `credit_redemption_codes_code_key`(`code`),
    INDEX `credit_redemption_codes_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 4. CreateTable: credit_redemption_records
CREATE TABLE IF NOT EXISTS `credit_redemption_records` (
    `id` VARCHAR(191) NOT NULL,
    `codeId` VARCHAR(191) NOT NULL,
    `code` VARCHAR(32) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `pointsGranted` INTEGER NOT NULL,
    `bucketId` VARCHAR(191) NULL,
    `redeemedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `credit_redemption_records_codeId_redeemedAt_idx`(`codeId`, `redeemedAt`),
    INDEX `credit_redemption_records_userId_redeemedAt_idx`(`userId`, `redeemedAt`),
    INDEX `credit_redemption_records_codeId_userId_idx`(`codeId`, `userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- 5. Backfill historical single-use invite redemptions idempotently
INSERT IGNORE INTO `platform_access_invite_redemptions` (
    `id`,
    `codeId`,
    `code`,
    `issuerType`,
    `issuerUserId`,
    `redeemedByUserId`,
    `bonusPoints`,
    `redeemedAt`
)
SELECT
    UUID(),
    `id`,
    `code`,
    `issuerType`,
    `issuerUserId`,
    `redeemedByUserId`,
    `bonusPoints`,
    COALESCE(`redeemedAt`, `updatedAt`, `createdAt`, NOW(3))
FROM `platform_access_invite_codes`
WHERE `redeemedByUserId` IS NOT NULL;

-- 6. Disable legacy unused whitelisted_issuer single-use codes without fixedOwnerUserId
UPDATE `platform_access_invite_codes`
SET
    `status` = 'disabled',
    `updatedAt` = NOW(3)
WHERE `issuerType` = 'whitelisted_issuer'
  AND `fixedOwnerUserId` IS NULL
  AND `status` = 'active'
  AND `redeemedByUserId` IS NULL;
