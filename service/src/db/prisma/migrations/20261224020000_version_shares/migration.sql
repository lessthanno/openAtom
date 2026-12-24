CREATE TABLE `version_shares` (
  `tokenHash` CHAR(64) NOT NULL,
  `title` VARCHAR(160) NOT NULL,
  `label` VARCHAR(32) NOT NULL,
  `archive` LONGBLOB NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`tokenHash`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
