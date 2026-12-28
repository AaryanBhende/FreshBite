-- Idempotent waiter temporary takeover and order item cancellation fields.
DROP PROCEDURE IF EXISTS add_waiter_temp_takeover_and_item_cancel;
DELIMITER //
CREATE PROCEDURE add_waiter_temp_takeover_and_item_cancel()
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='tables' AND COLUMN_NAME='is_temp_takeover') THEN
    ALTER TABLE `tables` ADD COLUMN is_temp_takeover TINYINT(1) NOT NULL DEFAULT 0 AFTER assigned_waiter_id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='tables' AND COLUMN_NAME='temp_previous_waiter_id') THEN
    ALTER TABLE `tables` ADD COLUMN temp_previous_waiter_id VARCHAR(50) NULL AFTER is_temp_takeover;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='tables' AND INDEX_NAME='idx_tables_temp_previous_waiter') THEN
    ALTER TABLE `tables` ADD KEY idx_tables_temp_previous_waiter (temp_previous_waiter_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='tables' AND CONSTRAINT_NAME='fk_tables_temp_previous_waiter') THEN
    ALTER TABLE `tables` ADD CONSTRAINT fk_tables_temp_previous_waiter FOREIGN KEY (temp_previous_waiter_id) REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='orders' AND COLUMN_NAME='is_cancelled') THEN
    ALTER TABLE orders ADD COLUMN is_cancelled TINYINT(1) NOT NULL DEFAULT 0 AFTER completed;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='orders' AND COLUMN_NAME='cancelled_at') THEN
    ALTER TABLE orders ADD COLUMN cancelled_at TIMESTAMP NULL DEFAULT NULL AFTER is_cancelled;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='orders' AND COLUMN_NAME='cancelled_by_user_id') THEN
    ALTER TABLE orders ADD COLUMN cancelled_by_user_id VARCHAR(50) NULL AFTER cancelled_at;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='orders' AND COLUMN_NAME='cancel_reason') THEN
    ALTER TABLE orders ADD COLUMN cancel_reason VARCHAR(255) NULL AFTER cancelled_by_user_id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='orders' AND INDEX_NAME='idx_orders_cancelled_active') THEN
    ALTER TABLE orders ADD KEY idx_orders_cancelled_active (is_cancelled, kitchen_status, completed);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='orders' AND INDEX_NAME='idx_orders_cancelled_by') THEN
    ALTER TABLE orders ADD KEY idx_orders_cancelled_by (cancelled_by_user_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='orders' AND CONSTRAINT_NAME='fk_orders_cancelled_by') THEN
    ALTER TABLE orders ADD CONSTRAINT fk_orders_cancelled_by FOREIGN KEY (cancelled_by_user_id) REFERENCES users(id) ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END //
DELIMITER ;
CALL add_waiter_temp_takeover_and_item_cancel();
DROP PROCEDURE add_waiter_temp_takeover_and_item_cancel;
