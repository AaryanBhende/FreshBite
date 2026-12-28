ALTER TABLE users
  MODIFY COLUMN role ENUM('user','admin','driver','kitchen','operator') DEFAULT 'user';

DROP PROCEDURE IF EXISTS add_operator_takeout_foundation;

DELIMITER //
CREATE PROCEDURE add_operator_takeout_foundation()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'payment_method'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN payment_method ENUM('online','cod') NULL AFTER order_type;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'payment_status'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN payment_status ENUM('pending','paid') NOT NULL DEFAULT 'pending' AFTER payment_method;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'payment_channel'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN payment_channel ENUM('online','cash','card','digital') NULL AFTER payment_status;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'kot_generated'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN kot_generated TINYINT(1) NOT NULL DEFAULT 0 AFTER payment_channel;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'kot_generated_at'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN kot_generated_at TIMESTAMP NULL DEFAULT NULL AFTER kot_generated;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'bill_generated_at'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN bill_generated_at TIMESTAMP NULL DEFAULT NULL AFTER kot_generated_at;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'operator_closed_at'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN operator_closed_at TIMESTAMP NULL DEFAULT NULL AFTER bill_generated_at;
  END IF;
END //
DELIMITER ;

CALL add_operator_takeout_foundation();
DROP PROCEDURE add_operator_takeout_foundation;

UPDATE orders
SET
  payment_method = CASE WHEN order_type = 'Takeout' THEN 'cod' ELSE payment_method END,
  payment_status = 'paid',
  payment_channel = CASE WHEN order_type = 'Takeout' THEN 'cash' ELSE payment_channel END,
  kot_generated = 1,
  kot_generated_at = COALESCE(kot_generated_at, created_at),
  bill_generated_at = CASE
    WHEN completed = 1 THEN COALESCE(bill_generated_at, created_at)
    ELSE bill_generated_at
  END,
  operator_closed_at = CASE
    WHEN completed = 1 THEN COALESCE(operator_closed_at, created_at)
    ELSE operator_closed_at
  END
WHERE payment_status = 'pending' AND kot_generated = 0;
