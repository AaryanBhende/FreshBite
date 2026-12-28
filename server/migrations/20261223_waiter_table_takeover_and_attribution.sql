-- 20261223_waiter_table_takeover_and_attribution.sql
-- Adds two coexisting capabilities without breaking existing checkout / KDS / operator / driver /
-- "take order on behalf of another waiter" workflows:
--   1. Table Takeover (reassignment): a waiter takes over another waiter's active shift/reservation
--      table; the table is reassigned and the action is written to table_takeover_logs.
--   2. Order Attribution: every order records who actually took it (orders.taken_by_user_id) and a
--      snapshot of the table owner at order time (orders.table_owner_waiter_id).
-- Idempotent / re-runnable on existing databases.

DROP PROCEDURE IF EXISTS add_waiter_table_takeover_and_attribution;

DELIMITER //
CREATE PROCEDURE add_waiter_table_takeover_and_attribution()
BEGIN
  -- 1. orders.taken_by_user_id : who actually took the order (derived from verified JWT only)
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'taken_by_user_id'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN taken_by_user_id VARCHAR(50) NULL DEFAULT NULL AFTER placed_by_waiter_id;
  END IF;

  -- 2. orders.table_owner_waiter_id : waiter who owned the table when the order was taken
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'table_owner_waiter_id'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN table_owner_waiter_id VARCHAR(50) NULL DEFAULT NULL AFTER taken_by_user_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND INDEX_NAME = 'idx_orders_taken_by'
  ) THEN
    ALTER TABLE orders ADD KEY idx_orders_taken_by (taken_by_user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND INDEX_NAME = 'idx_orders_table_owner'
  ) THEN
    ALTER TABLE orders ADD KEY idx_orders_table_owner (table_owner_waiter_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND CONSTRAINT_NAME = 'fk_orders_taken_by'
  ) THEN
    ALTER TABLE orders
      ADD CONSTRAINT fk_orders_taken_by FOREIGN KEY (taken_by_user_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND CONSTRAINT_NAME = 'fk_orders_table_owner'
  ) THEN
    ALTER TABLE orders
      ADD CONSTRAINT fk_orders_table_owner FOREIGN KEY (table_owner_waiter_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- 3. reservations.assigned_waiter_id : waiter currently responsible for the booking/table
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reservations' AND COLUMN_NAME = 'assigned_waiter_id'
  ) THEN
    ALTER TABLE reservations
      ADD COLUMN assigned_waiter_id VARCHAR(50) NULL DEFAULT NULL AFTER table_id;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reservations' AND INDEX_NAME = 'idx_res_assigned_waiter'
  ) THEN
    ALTER TABLE reservations ADD KEY idx_res_assigned_waiter (assigned_waiter_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reservations' AND CONSTRAINT_NAME = 'fk_res_assigned_waiter'
  ) THEN
    ALTER TABLE reservations
      ADD CONSTRAINT fk_res_assigned_waiter FOREIGN KEY (assigned_waiter_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  -- 4. table_takeover_logs : audit trail for waiters taking over a table/shift
  CREATE TABLE IF NOT EXISTS table_takeover_logs (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    reservation_id VARCHAR(60) DEFAULT NULL,
    table_id INT DEFAULT NULL,
    reservation_date DATE DEFAULT NULL,
    shift_code ENUM('lunch','dinner') DEFAULT NULL,
    previous_waiter_id VARCHAR(50) DEFAULT NULL,
    new_waiter_id VARCHAR(50) DEFAULT NULL,
    acted_by_user_id VARCHAR(50) DEFAULT NULL,
    note VARCHAR(255) DEFAULT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_takeover_reservation (reservation_id, created_at),
    KEY idx_takeover_table (table_id, created_at),
    KEY idx_takeover_new_waiter (new_waiter_id, created_at),
    CONSTRAINT fk_takeover_reservation FOREIGN KEY (reservation_id) REFERENCES reservations (id) ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT fk_takeover_table FOREIGN KEY (table_id) REFERENCES `tables` (id) ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT fk_takeover_prev_waiter FOREIGN KEY (previous_waiter_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT fk_takeover_new_waiter FOREIGN KEY (new_waiter_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT fk_takeover_actor FOREIGN KEY (acted_by_user_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
END //
DELIMITER ;

CALL add_waiter_table_takeover_and_attribution();
DROP PROCEDURE add_waiter_table_takeover_and_attribution;

-- 5. Non-destructive backfill: infer the taker for historical waiter-placed orders.
--    Only fills NULLs (never overwrites existing attribution); uninferable rows stay NULL so the
--    UI can show a fallback label.
UPDATE orders
SET taken_by_user_id = placed_by_waiter_id
WHERE taken_by_user_id IS NULL AND placed_by_waiter_id IS NOT NULL;
