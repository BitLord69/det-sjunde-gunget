CREATE TABLE `gallery_categories` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name_sv` text NOT NULL,
	`name_en` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `gallery_categories_slug_unique` ON `gallery_categories` (`slug`);--> statement-breakpoint
CREATE INDEX `gallery_categories_sort_order_idx` ON `gallery_categories` (`sort_order`);--> statement-breakpoint
ALTER TABLE `gallery_items` ADD `subcategory_id` text REFERENCES gallery_categories(id) ON UPDATE no action ON DELETE set null;--> statement-breakpoint
CREATE INDEX `gallery_items_subcategory_id_idx` ON `gallery_items` (`subcategory_id`);