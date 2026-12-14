-- Additive column for encrypted full phone number lookup in :8080 admin portal
ALTER TABLE `user`
  ADD COLUMN `phoneEncrypted` TEXT NULL;
