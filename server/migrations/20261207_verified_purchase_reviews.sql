ALTER TABLE `orders`
  ADD COLUMN `menu_item_id` varchar(50) DEFAULT NULL AFTER `user_id`,
  ADD KEY `idx_orders_review_eligibility` (`user_id`, `menu_item_id`, `completed`),
  ADD CONSTRAINT `fk_orders_menu_item`
    FOREIGN KEY (`menu_item_id`) REFERENCES `menu_items` (`id`)
    ON DELETE SET NULL ON UPDATE CASCADE;

UPDATE `orders` o
JOIN `menu_items` m ON m.`title` = o.`title`
SET o.`menu_item_id` = m.`id`
WHERE o.`menu_item_id` IS NULL
  AND (
    SELECT COUNT(*)
    FROM `menu_items` matches
    WHERE matches.`title` = o.`title`
  ) = 1;

ALTER TABLE `ratings`
  ADD COLUMN `verified_buyer` tinyint(1) NOT NULL DEFAULT '0' AFTER `created_at`;
