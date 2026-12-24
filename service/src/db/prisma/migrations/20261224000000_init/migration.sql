-- CreateTable
CREATE TABLE `users` (
    `id` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `agents` (
    `id` VARCHAR(191) NOT NULL,
    `slug` VARCHAR(191) NOT NULL,
    `name` VARCHAR(191) NOT NULL,
    `description` TEXT NOT NULL,
    `icon` VARCHAR(191) NOT NULL DEFAULT '?',
    `tags` VARCHAR(1000) NOT NULL DEFAULT '',
    `productType` VARCHAR(191) NOT NULL DEFAULT 'web',
    `skillMd` LONGTEXT NOT NULL,
    `publicId` INTEGER NOT NULL AUTO_INCREMENT,
    `deployedUrl` TEXT NULL,
    `flyAppName` VARCHAR(80) NULL,
    `sid` VARCHAR(32) NULL,
    `status` ENUM('DRAFT', 'BUILDING', 'PUBLISHED', 'SUSPENDED') NOT NULL DEFAULT 'DRAFT',
    `version` VARCHAR(191) NOT NULL DEFAULT '1.0.0',
    `creatorId` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `publishedAt` DATETIME(3) NULL,
    `sourceType` VARCHAR(191) NULL,
    `buildSessionId` VARCHAR(191) NULL,

    UNIQUE INDEX `agents_slug_key`(`slug`),
    UNIQUE INDEX `agents_publicId_key`(`publicId`),
    UNIQUE INDEX `agents_sid_key`(`sid`),
    UNIQUE INDEX `agents_buildSessionId_key`(`buildSessionId`),
    INDEX `agents_creatorId_idx`(`creatorId`),
    INDEX `agents_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `agent_versions` (
    `id` VARCHAR(191) NOT NULL,
    `agentId` VARCHAR(191) NOT NULL,
    `version` VARCHAR(191) NOT NULL,
    `message` TEXT NOT NULL,
    `skillMd` LONGTEXT NULL,
    `authorId` VARCHAR(191) NULL,
    `appSnapshotId` VARCHAR(191) NULL,
    `sourceLineageId` VARCHAR(191) NULL,
    `sourceRevision` INTEGER NULL,
    `sourceContentHash` VARCHAR(64) NULL,
    `sourceVerifiedAt` DATETIME(3) NULL,
    `sourceEvidence` VARCHAR(64) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `agent_versions_agentId_idx`(`agentId`),
    INDEX `idatoms_versions_snapshot`(`appSnapshotId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `build_sessions` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `buildType` VARCHAR(191) NOT NULL DEFAULT 'agent',
    `history` JSON NOT NULL,
    `historyRevision` INTEGER NOT NULL DEFAULT 0,
    `builtAgentId` VARCHAR(191) NULL,
    `builtAgentSlug` VARCHAR(191) NULL,
    `builtAgentName` VARCHAR(191) NULL,
    `builtAgentDesc` TEXT NULL,
    `builtAgentUrl` VARCHAR(191) NULL,
    `runtimeSessionId` VARCHAR(191) NULL,
    `runtimeState` JSON NULL,
    `title` VARCHAR(200) NOT NULL DEFAULT '',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `sourceLineageId` VARCHAR(191) NULL,
    `sourceRevisionCounter` INTEGER NOT NULL DEFAULT 0,

    INDEX `build_sessions_userId_updatedAt_idx`(`userId`, `updatedAt`),
    INDEX `idx_build_sessions_source_lineage`(`sourceLineageId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `studio_build_executions` (
    `executionId` VARCHAR(191) NOT NULL,
    `buildSessionId` VARCHAR(191) NOT NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'AWAITING_RUNTIME',
    `revision` INTEGER NOT NULL DEFAULT 0,
    `checkpoint` JSON NULL,
    `leaseOwner` VARCHAR(191) NULL,
    `leaseExpiresAt` DATETIME(3) NULL,
    `settlement` JSON NULL,
    `settlementRevision` INTEGER NOT NULL DEFAULT 0,
    `terminalEventId` VARCHAR(191) NULL,
    `settledAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `idx_studio_build_session_updated`(`buildSessionId`, `updatedAt`),
    INDEX `idx_studio_build_status_lease`(`status`, `leaseExpiresAt`),
    UNIQUE INDEX `uniq_studio_build_terminal_event`(`terminalEventId`),
    PRIMARY KEY (`executionId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `studio_build_events` (
    `eventId` VARCHAR(191) NOT NULL,
    `executionId` VARCHAR(191) NOT NULL,
    `sequence` INTEGER NOT NULL,
    `type` VARCHAR(64) NOT NULL,
    `payload` JSON NOT NULL,
    `occurredAt` DATETIME(3) NOT NULL,

    INDEX `idx_studio_build_event_replay`(`executionId`, `occurredAt`),
    UNIQUE INDEX `uniq_studio_build_event_sequence`(`executionId`, `sequence`),
    PRIMARY KEY (`eventId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `app_snapshots` (
    `id` VARCHAR(191) NOT NULL,
    `agentId` VARCHAR(191) NULL,
    `buildSessionId` VARCHAR(191) NULL,
    `archive` LONGBLOB NOT NULL,
    `archiveSize` INTEGER NOT NULL,
    `snapshotSource` VARCHAR(16) NOT NULL DEFAULT 'git',
    `note` VARCHAR(200) NULL,
    `sourceLineageId` VARCHAR(191) NULL,
    `sourceRevision` INTEGER NULL,
    `contentHash` VARCHAR(64) NULL,
    `verifiedAt` DATETIME(3) NULL,
    `sourceEvidence` VARCHAR(64) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `app_snapshots_agentId_createdAt_idx`(`agentId`, `createdAt`),
    INDEX `app_snapshots_buildSessionId_createdAt_idx`(`buildSessionId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `decision_answers` (
    `id` VARCHAR(191) NOT NULL,
    `session_id` VARCHAR(191) NOT NULL,
    `decision_id` VARCHAR(191) NOT NULL,
    `question` TEXT NOT NULL,
    `options` JSON NOT NULL,
    `user_choice` JSON NOT NULL,
    `answered_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `decision_answers_session_id_decision_id_idx`(`session_id`, `decision_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `agents` ADD CONSTRAINT `agents_creatorId_fkey` FOREIGN KEY (`creatorId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `agents` ADD CONSTRAINT `agents_buildSessionId_fkey` FOREIGN KEY (`buildSessionId`) REFERENCES `build_sessions`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `agent_versions` ADD CONSTRAINT `agent_versions_agentId_fkey` FOREIGN KEY (`agentId`) REFERENCES `agents`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `agent_versions` ADD CONSTRAINT `agent_versions_appSnapshotId_fkey` FOREIGN KEY (`appSnapshotId`) REFERENCES `app_snapshots`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `build_sessions` ADD CONSTRAINT `build_sessions_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `studio_build_executions` ADD CONSTRAINT `studio_build_executions_buildSessionId_fkey` FOREIGN KEY (`buildSessionId`) REFERENCES `build_sessions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `studio_build_events` ADD CONSTRAINT `studio_build_events_executionId_fkey` FOREIGN KEY (`executionId`) REFERENCES `studio_build_executions`(`executionId`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `app_snapshots` ADD CONSTRAINT `app_snapshots_agentId_fkey` FOREIGN KEY (`agentId`) REFERENCES `agents`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `app_snapshots` ADD CONSTRAINT `app_snapshots_buildSessionId_fkey` FOREIGN KEY (`buildSessionId`) REFERENCES `build_sessions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

