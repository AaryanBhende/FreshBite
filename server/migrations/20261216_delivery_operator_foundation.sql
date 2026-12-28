ALTER TABLE users
  MODIFY COLUMN role ENUM('user','admin','driver','kitchen','operator') DEFAULT 'user';

DROP PROCEDURE IF EXISTS add_delivery_operator_foundation;

DELIMITER //
CREATE PROCEDURE add_delivery_operator_foundation()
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
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'operator_ready_at'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN operator_ready_at TIMESTAMP NULL DEFAULT NULL AFTER kot_generated_at;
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
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'driver_pickup_confirmed_at'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN driver_pickup_confirmed_at TIMESTAMP NULL DEFAULT NULL AFTER bill_generated_at;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'delivery_completed_at'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN delivery_completed_at TIMESTAMP NULL DEFAULT NULL AFTER driver_pickup_confirmed_at;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'delivery_otp_sent_at'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN delivery_otp_sent_at DATETIME NULL DEFAULT NULL AFTER delivery_status;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'delivery_otp_verified_at'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN delivery_otp_verified_at DATETIME NULL DEFAULT NULL AFTER delivery_otp_sent_at;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'cod_collected_amount'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN cod_collected_amount DECIMAL(10,2) NULL DEFAULT NULL AFTER delivery_otp_verified_at;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'operator_closed_at'
  ) THEN
    ALTER TABLE orders
      ADD COLUMN operator_closed_at TIMESTAMP NULL DEFAULT NULL AFTER delivery_completed_at;
  END IF;

  ALTER TABLE orders
    MODIFY COLUMN payment_method ENUM('online','cod') NULL,
    MODIFY COLUMN payment_status ENUM('pending','paid') NOT NULL DEFAULT 'pending',
    MODIFY COLUMN payment_channel ENUM('online','cash','card','digital') NULL,
    MODIFY COLUMN delivery_status ENUM('assigned','accepted','picked_up','awaiting_otp','delivered','failed') NULL DEFAULT NULL;
END //
DELIMITER ;

CALL add_delivery_operator_foundation();
DROP PROCEDURE add_delivery_operator_foundation;

UPDATE orders
SET
  payment_method = COALESCE(payment_method, 'cod'),
  payment_status = CASE
    WHEN delivery_status = 'delivered' OR completed = 1 THEN 'paid'
    ELSE 'pending'
  END,
  payment_channel = CASE
    WHEN COALESCE(payment_method, 'cod') = 'online' THEN 'online'
    WHEN COALESCE(payment_method, 'cod') = 'cod'
      AND (delivery_status = 'delivered' OR completed = 1) THEN 'cash'
    ELSE payment_channel
  END,
  kot_generated = 1,
  kot_generated_at = COALESCE(kot_generated_at, created_at),
  operator_ready_at = CASE
    WHEN kitchen_status = 'ready' THEN COALESCE(operator_ready_at, created_at)
    ELSE operator_ready_at
  END,
  bill_generated_at = CASE
    WHEN delivery_status = 'delivered' OR completed = 1 THEN COALESCE(bill_generated_at, created_at)
    ELSE bill_generated_at
  END,
  driver_pickup_confirmed_at = CASE
    WHEN delivery_status IN ('picked_up','awaiting_otp','delivered') THEN COALESCE(driver_pickup_confirmed_at, created_at)
    ELSE driver_pickup_confirmed_at
  END,
  delivery_completed_at = CASE
    WHEN delivery_status = 'delivered' OR completed = 1 THEN COALESCE(delivery_completed_at, created_at)
    ELSE delivery_completed_at
  END,
  operator_closed_at = CASE
    WHEN delivery_status = 'delivered' OR completed = 1 THEN COALESCE(operator_closed_at, created_at)
    ELSE operator_closed_at
  END,
  delivery_otp_sent_at = COALESCE(
    delivery_otp_sent_at,
    CASE
      WHEN delivery_otp_expires_at IS NOT NULL THEN DATE_SUB(delivery_otp_expires_at, INTERVAL 5 MINUTE)
      ELSE NULL
    END
  ),
  delivery_otp_verified_at = CASE
    WHEN delivery_status = 'delivered' OR completed = 1
      THEN COALESCE(delivery_otp_verified_at, created_at)
    ELSE delivery_otp_verified_at
  END
WHERE order_type = 'Delivery';

UPDATE orders o
JOIN (
  SELECT order_id,
    SUM(price * quantity) + MAX(delivery_fee) + MAX(tip_amount) AS collected_total
  FROM orders
  WHERE order_type = 'Delivery'
  GROUP BY order_id
) totals ON totals.order_id = o.order_id
SET o.cod_collected_amount = COALESCE(
  o.cod_collected_amount,
  ROUND(totals.collected_total, 2)
)
WHERE o.order_type = 'Delivery'
  AND COALESCE(o.payment_method, 'cod') = 'cod'
  AND (o.delivery_status = 'delivered' OR o.completed = 1);
