ALTER TABLE users
  MODIFY COLUMN role ENUM('user','admin','driver','kitchen','operator','waiter') DEFAULT 'user';

DROP PROCEDURE IF EXISTS add_waiter_dinein_foundation;

DELIMITER //
CREATE PROCEDURE add_waiter_dinein_foundation()
BEGIN
  -- 1. Extend `tables` with waiter assignment and service status
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tables' AND COLUMN_NAME = 'assigned_waiter_id'
  ) THEN
    ALTER TABLE tables
      ADD COLUMN assigned_waiter_id VARCHAR(50) NULL DEFAULT NULL AFTER capacity;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tables' AND COLUMN_NAME = 'service_status'
  ) THEN
    ALTER TABLE tables
      ADD COLUMN service_status ENUM('available','occupied','billing','cleaning') NOT NULL DEFAULT 'available' AFTER assigned_waiter_id;
  END IF;

  ALTER TABLE tables
    MODIFY COLUMN service_status ENUM('available','occupied','billing','cleaning') NOT NULL DEFAULT 'available';

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tables' AND INDEX_NAME = 'idx_tables_assigned_waiter'
  ) THEN
    ALTER TABLE tables
      ADD KEY idx_tables_assigned_waiter (assigned_waiter_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tables' AND CONSTRAINT_NAME = 'fk_tables_assigned_waiter'
  ) THEN
    ALTER TABLE tables
      ADD CONSTRAINT fk_tables_assigned_waiter FOREIGN KEY (assigned_waiter_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- 2. Create `dining_sessions` table for multi-round dine-in grouping
  CREATE TABLE IF NOT EXISTS dining_sessions (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    table_id INT NOT NULL,
    reservation_id VARCHAR(60) DEFAULT NULL,
    status ENUM('open','billing','closed') NOT NULL DEFAULT 'open',
    opened_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    bill_requested_at TIMESTAMP NULL DEFAULT NULL,
    bill_requested_by_waiter_id VARCHAR(50) DEFAULT NULL,
    closed_at TIMESTAMP NULL DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_dining_sessions_table_status (table_id, status),
    KEY idx_dining_sessions_reservation (reservation_id),
    KEY idx_dining_sessions_waiter (bill_requested_by_waiter_id),
    CONSTRAINT fk_dining_sessions_table FOREIGN KEY (table_id) REFERENCES tables (id) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT fk_dining_sessions_reservation FOREIGN KEY (reservation_id) REFERENCES reservations (id) ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT fk_dining_sessions_waiter FOREIGN KEY (bill_requested_by_waiter_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

  -- 3. Extend `orders` with dine-in session, waiter attribution, and item-lifecycle columns
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'dining_session_id'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN dining_session_id BIGINT UNSIGNED NULL DEFAULT NULL AFTER table_ids;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'placed_by_waiter_id'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN placed_by_waiter_id VARCHAR(50) NULL DEFAULT NULL AFTER dining_session_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'item_status'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN item_status ENUM('pending','sent_to_kitchen','preparing','ready','served','cancelled') NOT NULL DEFAULT 'sent_to_kitchen' AFTER kitchen_status;
  END IF;

  ALTER TABLE orders
    MODIFY COLUMN item_status ENUM('pending','sent_to_kitchen','preparing','ready','served','cancelled') NOT NULL DEFAULT 'sent_to_kitchen';

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'item_done_at'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN item_done_at TIMESTAMP NULL DEFAULT NULL AFTER item_status;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'served_at'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN served_at TIMESTAMP NULL DEFAULT NULL AFTER item_done_at;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'bill_generated_at'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN bill_generated_at TIMESTAMP NULL DEFAULT NULL AFTER operator_ready_at;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'operator_closed_at'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN operator_closed_at TIMESTAMP NULL DEFAULT NULL AFTER delivery_completed_at;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND INDEX_NAME = 'idx_orders_dining_session'
  ) THEN
    ALTER TABLE orders
      ADD KEY idx_orders_dining_session (dining_session_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND INDEX_NAME = 'idx_orders_waiter'
  ) THEN
    ALTER TABLE orders
      ADD KEY idx_orders_waiter (placed_by_waiter_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND INDEX_NAME = 'idx_orders_item_status'
  ) THEN
    ALTER TABLE orders
      ADD KEY idx_orders_item_status (item_status, order_type);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND CONSTRAINT_NAME = 'fk_orders_dining_session'
  ) THEN
    ALTER TABLE orders
      ADD CONSTRAINT fk_orders_dining_session FOREIGN KEY (dining_session_id) REFERENCES dining_sessions (id) ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND CONSTRAINT_NAME = 'fk_orders_waiter'
  ) THEN
    ALTER TABLE orders
      ADD CONSTRAINT fk_orders_waiter FOREIGN KEY (placed_by_waiter_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END //
DELIMITER ;

CALL add_waiter_dinein_foundation();
DROP PROCEDURE add_waiter_dinein_foundation;

-- 4. Backfill existing Dine In orders safely without altering Takeout or Delivery rows
UPDATE orders
SET
  item_status = CASE
    WHEN completed = 1 OR operator_closed_at IS NOT NULL THEN 'served'
    WHEN kitchen_status = 'ready' OR is_cooked = 1 THEN 'ready'
    WHEN kitchen_status = 'preparing' THEN 'preparing'
    ELSE 'sent_to_kitchen'
  END,
  item_done_at = CASE
    WHEN completed = 1 OR operator_closed_at IS NOT NULL OR kitchen_status = 'ready' OR is_cooked = 1
      THEN COALESCE(item_done_at, operator_closed_at, created_at)
    ELSE item_done_at
  END,
  served_at = CASE
    WHEN completed = 1 OR operator_closed_at IS NOT NULL
      THEN COALESCE(served_at, operator_closed_at, created_at)
    ELSE served_at
  END,
  bill_generated_at = CASE
    WHEN completed = 1 OR operator_closed_at IS NOT NULL
      THEN COALESCE(bill_generated_at, operator_closed_at, created_at)
    ELSE bill_generated_at
  END,
  operator_closed_at = CASE
    WHEN completed = 1
      THEN COALESCE(operator_closed_at, created_at)
    ELSE operator_closed_at
  END
WHERE order_type = 'Dine In';
