CREATE TABLE `preview_data` (
  `buildSessionId` VARCHAR(191) NOT NULL,
  `payload` MEDIUMBLOB NOT NULL,
  `sha256` CHAR(64) NOT NULL,
  `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`buildSessionId`),
  CONSTRAINT `preview_data_buildSessionId_fkey` FOREIGN KEY (`buildSessionId`)
    REFERENCES `build_sessions`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
