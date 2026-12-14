-- Whitelist invite issuer fields on user
ALTER TABLE `user`
  ADD COLUMN `inviteIssuerEnabled` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `inviteIssuerQuota` INTEGER NULL,
  ADD COLUMN `inviteIssuerBonusPoints` INTEGER NOT NULL DEFAULT 300,
  ADD COLUMN `inviteIssuerGrantedAt` DATETIME(3) NULL,
  ADD COLUMN `inviteIssuerGrantedBy` VARCHAR(191) NULL;

-- Evolve platform_access_invite_codes into unified single-code / one-code-per-account table
ALTER TABLE `platform_access_invite_codes`
  ADD COLUMN `issuerType` VARCHAR(24) NOT NULL DEFAULT 'platform',
  ADD COLUMN `issuerUserId` VARCHAR(191) NULL,
  ADD COLUMN `redeemedByUserId` VARCHAR(191) NULL,
  ADD COLUMN `redeemedAt` DATETIME(3) NULL,
  MODIFY COLUMN `maxUses` INTEGER NOT NULL DEFAULT 1;

CREATE UNIQUE INDEX `platform_access_invite_codes_redeemedByUserId_key`
  ON `platform_access_invite_codes`(`redeemedByUserId`);

CREATE INDEX `platform_access_invite_codes_issuerUserId_status_createdAt_idx`
  ON `platform_access_invite_codes`(`issuerUserId`, `status`, `createdAt`);
