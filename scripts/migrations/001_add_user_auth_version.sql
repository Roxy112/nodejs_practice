-- Migration: 001_add_user_auth_version.sql
-- Purpose: Add auth_version column to existing `user` table (idempotent for MySQL 8.4).
-- Target column matches scripts/schema.sql:
--   `auth_version` INT UNSIGNED NOT NULL DEFAULT 1 COMMENT '认证版本号'

SET NAMES utf8mb4;

SET @col_exists := (
    SELECT COUNT(*)
    FROM INFORMATION_SCHEMA.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE()
      AND TABLE_NAME = 'user'
      AND COLUMN_NAME = 'auth_version'
);

SET @sql := IF(
    @col_exists = 0,
    'ALTER TABLE `user` ADD COLUMN `auth_version` INT UNSIGNED NOT NULL DEFAULT 1 COMMENT ''认证版本号'' AFTER `updated_at`',
    'SELECT ''Column user.auth_version already exists, skipping migration.'' AS status'
);

PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
