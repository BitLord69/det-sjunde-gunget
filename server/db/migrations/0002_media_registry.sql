CREATE TABLE IF NOT EXISTS `media_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`storage_provider` text NOT NULL,
	`store_namespace` text DEFAULT '' NOT NULL,
	`object_key` text NOT NULL,
	`canonical_url` text NOT NULL,
	`classification` text DEFAULT 'MANAGED_STORAGE' NOT NULL,
	`original_filename` text,
	`content_type` text DEFAULT 'application/octet-stream' NOT NULL,
	`detected_media_type` text,
	`size_bytes` integer,
	`sha256` text,
	`width` integer,
	`height` integer,
	`duration_seconds` integer,
	`lifecycle_status` text DEFAULT 'PENDING_UPLOAD' NOT NULL,
	`verification_status` text DEFAULT 'UNVERIFIED' NOT NULL,
	`is_protected` integer DEFAULT false NOT NULL,
	`protection_reason` text,
	`upload_operation_id` text,
	`last_verified_at` integer,
	`unreferenced_since` integer,
	`retention_eligible_at` integer,
	`admin_note` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `media_assets_identity_unique` ON `media_assets` (`storage_provider`,`store_namespace`,`object_key`);--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `media_assets_upload_op_unique` ON `media_assets` (`upload_operation_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `media_assets_canonical_url_idx` ON `media_assets` (`canonical_url`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `media_assets_sha256_idx` ON `media_assets` (`sha256`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `media_assets_lifecycle_status_idx` ON `media_assets` (`lifecycle_status`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `media_assets_retention_eligible_idx` ON `media_assets` (`retention_eligible_at`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `media_references` (
	`id` text PRIMARY KEY NOT NULL,
	`media_asset_id` text NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`field_name` text NOT NULL,
	`locale` text DEFAULT '' NOT NULL,
	`reference_kind` text DEFAULT 'direct' NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`media_asset_id`) REFERENCES `media_assets`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS `media_references_unique` ON `media_references` (`media_asset_id`,`entity_type`,`entity_id`,`field_name`,`locale`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `media_references_asset_idx` ON `media_references` (`media_asset_id`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `media_references_entity_idx` ON `media_references` (`entity_type`,`entity_id`);