CREATE TABLE `video_categories` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name_sv` text NOT NULL,
	`name_en` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `video_categories_slug_unique` ON `video_categories` (`slug`);--> statement-breakpoint
CREATE INDEX `video_categories_sort_order_idx` ON `video_categories` (`sort_order`);--> statement-breakpoint
ALTER TABLE `videos` ADD `category_id` text REFERENCES video_categories(id) ON UPDATE no action ON DELETE set null;--> statement-breakpoint
CREATE INDEX `videos_category_id_idx` ON `videos` (`category_id`);