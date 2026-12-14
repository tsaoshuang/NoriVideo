-- CreateTable
CREATE TABLE `cover_snapshots` (
    `id` VARCHAR(191) NOT NULL,
    `workspaceOwnerId` VARCHAR(191) NOT NULL,
    `workId` VARCHAR(191) NULL,
    `projectId` VARCHAR(191) NULL,
    `version` VARCHAR(191) NOT NULL,
    `storageKey` VARCHAR(512) NULL,
    `materialId` VARCHAR(191) NULL,
    `kind` VARCHAR(16) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `cover_snapshots_workId_key`(`workId`),
    UNIQUE INDEX `cover_snapshots_projectId_key`(`projectId`),
    INDEX `cover_snapshots_workspaceOwnerId_updatedAt_idx`(`workspaceOwnerId`, `updatedAt`),
    CONSTRAINT `cover_target` CHECK ((`workId` IS NULL) <> (`projectId` IS NULL)),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

