CREATE TABLE `gig_gallery_items` (
	`id` text PRIMARY KEY NOT NULL,
	`gig_id` text NOT NULL,
	`gallery_item_id` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`gig_id`) REFERENCES `gigs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`gallery_item_id`) REFERENCES `gallery_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `gig_gallery_items_gig_item_unique` ON `gig_gallery_items` (`gig_id`,`gallery_item_id`);--> statement-breakpoint
CREATE INDEX `gig_gallery_items_gig_sort_idx` ON `gig_gallery_items` (`gig_id`,`sort_order`);--> statement-breakpoint
CREATE INDEX `gig_gallery_items_item_idx` ON `gig_gallery_items` (`gallery_item_id`);--> statement-breakpoint
CREATE TABLE `gig_videos` (
	`id` text PRIMARY KEY NOT NULL,
	`gig_id` text NOT NULL,
	`video_id` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`gig_id`) REFERENCES `gigs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`video_id`) REFERENCES `videos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `gig_videos_gig_video_unique` ON `gig_videos` (`gig_id`,`video_id`);--> statement-breakpoint
CREATE INDEX `gig_videos_gig_sort_idx` ON `gig_videos` (`gig_id`,`sort_order`);--> statement-breakpoint
CREATE INDEX `gig_videos_video_idx` ON `gig_videos` (`video_id`);