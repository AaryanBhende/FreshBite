ALTER TABLE `users`
  ADD COLUMN `is_available` tinyint(1) NOT NULL DEFAULT '1' AFTER `role`;
