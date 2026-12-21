CREATE TABLE `band_milestones` (
	`id` text PRIMARY KEY NOT NULL,
	`milestone_key` text NOT NULL,
	`category` text NOT NULL,
	`threshold_or_year` integer NOT NULL,
	`subject_id` text,
	`title` text NOT NULL,
	`message` text NOT NULL,
	`delivery_status` text NOT NULL,
	`status_reason` text,
	`evaluated_date` text NOT NULL,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`last_attempted_at` integer,
	`delivered_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `band_milestones_key_unique` ON `band_milestones` (`milestone_key`);--> statement-breakpoint
CREATE INDEX `band_milestones_status_idx` ON `band_milestones` (`delivery_status`);--> statement-breakpoint
CREATE INDEX `band_milestones_category_idx` ON `band_milestones` (`category`);