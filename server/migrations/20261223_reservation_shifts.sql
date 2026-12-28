-- Migration: Convert reservations from hourly slots to fixed full-shift reservations (lunch / dinner)

DROP PROCEDURE IF EXISTS add_reservation_shifts;

DELIMITER //
CREATE PROCEDURE add_reservation_shifts()
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reservations' AND COLUMN_NAME = 'shift_code'
  ) THEN
    ALTER TABLE reservations
      ADD COLUMN shift_code ENUM('lunch', 'dinner') NULL AFTER end_time;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'reservations' AND INDEX_NAME = 'idx_res_date_shift_status'
  ) THEN
    ALTER TABLE reservations
      ADD KEY idx_res_date_shift_status (reservation_date, shift_code, status);
  END IF;
END //
DELIMITER ;

CALL add_reservation_shifts();
DROP PROCEDURE add_reservation_shifts;

UPDATE reservations
SET
  shift_code = CASE
    WHEN COALESCE(start_time, TIME(time_slot)) < '16:00:00' THEN 'lunch'
    ELSE 'dinner'
  END,
  start_time = CASE
    WHEN COALESCE(start_time, TIME(time_slot)) < '16:00:00' THEN '11:00:00'
    ELSE '19:00:00'
  END,
  end_time = CASE
    WHEN COALESCE(start_time, TIME(time_slot)) < '16:00:00' THEN '16:00:00'
    ELSE '23:00:00'
  END,
  time_slot = CASE
    WHEN COALESCE(start_time, TIME(time_slot)) < '16:00:00' THEN '11:00'
    ELSE '19:00'
  END
WHERE shift_code IS NULL;
