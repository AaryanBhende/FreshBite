-- Idempotent delivery ratings and post-delivery tip table.
-- Keeps existing orders.tip_amount intact for checkout-time tips.
CREATE TABLE IF NOT EXISTS `delivery_ratings` (
  `id` bigint unsigned NOT NULL AUTO_INCREMENT,
  `order_id` varchar(50) NOT NULL,
  `user_id` varchar(50) NOT NULL,
  `driver_id` varchar(50) DEFAULT NULL,
  `rating` tinyint unsigned NOT NULL,
  `comment` text,
  `tip_percent` tinyint unsigned DEFAULT NULL,
  `tip_amount` decimal(10,2) NOT NULL DEFAULT '0.00',
  `created_at` timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_delivery_ratings_order` (`order_id`),
  KEY `idx_delivery_ratings_user` (`user_id`),
  KEY `idx_delivery_ratings_driver` (`driver_id`),
  KEY `idx_delivery_ratings_created` (`created_at`),
  CONSTRAINT `fk_delivery_ratings_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT `fk_delivery_ratings_driver` FOREIGN KEY (`driver_id`) REFERENCES `users` (`id`) ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT `chk_delivery_ratings_rating` CHECK (`rating` BETWEEN 1 AND 5),
  CONSTRAINT `chk_delivery_ratings_tip_percent` CHECK (`tip_percent` IS NULL OR `tip_percent` IN (0, 10, 15, 20))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
