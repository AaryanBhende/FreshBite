CREATE TABLE IF NOT EXISTS table_assignments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  table_id INT NOT NULL,
  waiter_id VARCHAR(50) DEFAULT NULL,
  assigned_by_user_id VARCHAR(50) DEFAULT NULL,
  action ENUM('assign','reassign','unassign','bulk_assign') NOT NULL,
  is_active TINYINT(1) NOT NULL DEFAULT 1,
  assigned_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  ended_at TIMESTAMP NULL DEFAULT NULL,
  PRIMARY KEY (id),
  KEY idx_table_assignments_table (table_id, is_active),
  KEY idx_table_assignments_waiter (waiter_id, is_active),
  KEY idx_table_assignments_assigned_at (assigned_at),
  CONSTRAINT fk_table_assignments_table FOREIGN KEY (table_id) REFERENCES tables (id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_table_assignments_waiter FOREIGN KEY (waiter_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT fk_table_assignments_admin FOREIGN KEY (assigned_by_user_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS table_status_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  table_id INT NOT NULL,
  dining_session_id BIGINT UNSIGNED DEFAULT NULL,
  previous_status ENUM('available','occupied','billing','cleaning') DEFAULT NULL,
  new_status ENUM('available','occupied','billing','cleaning') NOT NULL,
  changed_by_user_id VARCHAR(50) DEFAULT NULL,
  reason VARCHAR(255) DEFAULT NULL,
  changed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_table_status_history_table (table_id, changed_at),
  KEY idx_table_status_history_session (dining_session_id),
  CONSTRAINT fk_table_status_history_table FOREIGN KEY (table_id) REFERENCES tables (id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT fk_table_status_history_session FOREIGN KEY (dining_session_id) REFERENCES dining_sessions (id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT fk_table_status_history_user FOREIGN KEY (changed_by_user_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS order_activity (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id VARCHAR(50) DEFAULT NULL,
  dining_session_id BIGINT UNSIGNED DEFAULT NULL,
  table_id INT DEFAULT NULL,
  actor_user_id VARCHAR(50) DEFAULT NULL,
  actor_role VARCHAR(30) DEFAULT NULL,
  event_type VARCHAR(80) NOT NULL,
  metadata_json JSON DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_order_activity_order (order_id, created_at),
  KEY idx_order_activity_session (dining_session_id, created_at),
  KEY idx_order_activity_table (table_id, created_at),
  CONSTRAINT fk_order_activity_session FOREIGN KEY (dining_session_id) REFERENCES dining_sessions (id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT fk_order_activity_table FOREIGN KEY (table_id) REFERENCES tables (id) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT fk_order_activity_actor FOREIGN KEY (actor_user_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Sync any pre-existing tables.assigned_waiter_id into table_assignments idempotently
INSERT INTO table_assignments (table_id, waiter_id, assigned_by_user_id, action, is_active)
SELECT t.id, t.assigned_waiter_id, NULL, 'assign', 1
FROM tables t
WHERE t.assigned_waiter_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM table_assignments ta
    WHERE ta.table_id = t.id AND ta.is_active = 1
  );
