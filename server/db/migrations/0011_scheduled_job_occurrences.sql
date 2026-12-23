CREATE TABLE `scheduled_job_occurrences` (
	`id` text PRIMARY KEY NOT NULL,
	`occurrence_key` text NOT NULL,
	`job_key` text NOT NULL,
	`occurrence_date` text NOT NULL,
	`status` text NOT NULL,
	`active_run_id` text,
	`active_owner_id` text,
	`attempt_count` integer DEFAULT 1 NOT NULL,
	`last_run_status` text,
	`completed_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scheduled_job_occurrences_key_unique` ON `scheduled_job_occurrences` (`occurrence_key`);--> statement-breakpoint
CREATE INDEX `scheduled_job_occurrences_job_date_idx` ON `scheduled_job_occurrences` (`job_key`,`occurrence_date`);--> statement-breakpoint
CREATE INDEX `scheduled_job_occurrences_status_idx` ON `scheduled_job_occurrences` (`status`);