CREATE TABLE `scheduled_job_locks` (
	`job_key` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`trigger` text NOT NULL,
	`acquired_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `scheduled_job_locks_expires_idx` ON `scheduled_job_locks` (`expires_at`);--> statement-breakpoint
CREATE TABLE `scheduled_job_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`job_key` text NOT NULL,
	`trigger` text NOT NULL,
	`triggered_by` text,
	`status` text NOT NULL,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`duration_ms` integer,
	`summary_sv` text,
	`counters_json` text,
	`error_code` text,
	`error_message` text,
	`lease_owner_id` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `scheduled_job_runs_job_started_idx` ON `scheduled_job_runs` (`job_key`,`started_at`);--> statement-breakpoint
CREATE INDEX `scheduled_job_runs_status_started_idx` ON `scheduled_job_runs` (`status`,`started_at`);--> statement-breakpoint
CREATE INDEX `scheduled_job_runs_started_at_idx` ON `scheduled_job_runs` (`started_at`);--> statement-breakpoint
CREATE TABLE `scheduled_report_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`delivery_key` text NOT NULL,
	`job_key` text NOT NULL,
	`report_type` text NOT NULL,
	`schedule_period_key` text NOT NULL,
	`range_key` text NOT NULL,
	`destination_fingerprint` text NOT NULL,
	`delivery_status` text NOT NULL,
	`status_reason` text,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`last_attempted_at` integer,
	`delivered_at` integer,
	`run_id` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `scheduled_report_deliveries_key_unique` ON `scheduled_report_deliveries` (`delivery_key`);--> statement-breakpoint
CREATE INDEX `scheduled_report_deliveries_status_idx` ON `scheduled_report_deliveries` (`delivery_status`);--> statement-breakpoint
CREATE INDEX `scheduled_report_deliveries_period_idx` ON `scheduled_report_deliveries` (`schedule_period_key`);