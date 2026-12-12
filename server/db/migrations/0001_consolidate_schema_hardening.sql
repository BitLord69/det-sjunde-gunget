CREATE TABLE `admin_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`admin_id` text NOT NULL,
	`provider` text NOT NULL,
	`provider_account_id` text NOT NULL,
	`email` text,
	`username` text,
	`name` text,
	`avatar_url` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`admin_id`) REFERENCES `admins`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `admin_accounts_provider_identity_unique` ON `admin_accounts` (`provider`,`provider_account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `admin_accounts_admin_provider_unique` ON `admin_accounts` (`admin_id`,`provider`);--> statement-breakpoint
CREATE TABLE `admin_home_preferences` (
	`admin_id` text PRIMARY KEY NOT NULL,
	`home_path` text DEFAULT '/admin/songs' NOT NULL,
	FOREIGN KEY (`admin_id`) REFERENCES `admins`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `admin_oauth_states` (
	`state_hash` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`action` text NOT NULL,
	`admin_id` text,
	`session_hash` text,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `admin_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`user_id` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `admins`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `admin_sessions_token_unique` ON `admin_sessions` (`token`);--> statement-breakpoint
CREATE TABLE `admins` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`username` text NOT NULL,
	`role` text NOT NULL,
	`password_hash` text,
	`salt` text,
	`provider` text DEFAULT 'credentials' NOT NULL,
	`avatar_url` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `admins_email_unique` ON `admins` (`email`);--> statement-breakpoint
CREATE UNIQUE INDEX `admins_username_unique` ON `admins` (`username`);--> statement-breakpoint
CREATE TABLE `analytics_events` (
	`id` text PRIMARY KEY NOT NULL,
	`event_type` text DEFAULT 'pageview' NOT NULL,
	`path` text DEFAULT '/' NOT NULL,
	`visitor_hash` text NOT NULL,
	`referrer` text,
	`campaign` text,
	`country` text,
	`city` text,
	`device_type` text,
	`os` text,
	`browser` text,
	`locale` text DEFAULT 'sv',
	`target_id` text,
	`target_label` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_analytics_created_at` ON `analytics_events` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_analytics_event_type` ON `analytics_events` (`event_type`);--> statement-breakpoint
CREATE TABLE `banned_emails` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`reason` text,
	`banned_by` text,
	`banned_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `banned_emails_email_idx` ON `banned_emails` (`email`);--> statement-breakpoint
CREATE TABLE `epk_documents` (
	`id` text PRIMARY KEY NOT NULL,
	`title_sv` text NOT NULL,
	`title_en` text,
	`description_sv` text,
	`description_en` text,
	`file_url` text NOT NULL,
	`file_type` text DEFAULT 'pdf' NOT NULL,
	`file_size` text,
	`category` text DEFAULT 'poster',
	`sort_order` integer DEFAULT 0 NOT NULL,
	`is_active` integer DEFAULT true NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `fan_submissions` (
	`id` text PRIMARY KEY NOT NULL,
	`media_url` text NOT NULL,
	`caption` text,
	`location` text,
	`taken_when` text,
	`uploader_email` text NOT NULL,
	`uploader_name` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`rotation` integer DEFAULT 0,
	`fastener_type` text DEFAULT 'pin',
	`pin_color` text DEFAULT 'random',
	`is_machine_fan` integer DEFAULT false NOT NULL,
	`reviewed_at` integer,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `gig_setlist_items` (
	`id` text PRIMARY KEY NOT NULL,
	`gig_id` text NOT NULL,
	`song_id` text,
	`title` text NOT NULL,
	`artist` text,
	`is_original` integer DEFAULT false NOT NULL,
	`set_name` text DEFAULT 'Set 1' NOT NULL,
	`notes` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`gig_id`) REFERENCES `gigs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`song_id`) REFERENCES `songs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `gig_setlist_items_gig_id_idx` ON `gig_setlist_items` (`gig_id`);--> statement-breakpoint
CREATE INDEX `gig_setlist_items_song_id_idx` ON `gig_setlist_items` (`song_id`);--> statement-breakpoint
CREATE TABLE `merch_products` (
	`id` text PRIMARY KEY NOT NULL,
	`product_type_id` text NOT NULL,
	`name` text DEFAULT 'Det 7:e gunget' NOT NULL,
	`type_sv` text NOT NULL,
	`type_en` text NOT NULL,
	`category_sv` text DEFAULT 'Kläder & Mode' NOT NULL,
	`category_en` text DEFAULT 'Apparel & Clothing' NOT NULL,
	`price` text NOT NULL,
	`price_amount` integer DEFAULT 0 NOT NULL,
	`currency` text DEFAULT 'SEK' NOT NULL,
	`image_url` text NOT NULL,
	`product_url` text NOT NULL,
	`is_active` integer DEFAULT true NOT NULL,
	`last_synced_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `rate_limit_entries` (
	`key` text PRIMARY KEY NOT NULL,
	`scope` text NOT NULL,
	`count` integer DEFAULT 1 NOT NULL,
	`window_start` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `idx_rate_limit_expires_at` ON `rate_limit_entries` (`expires_at`);--> statement-breakpoint
CREATE TABLE `setlist_items` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`artist` text,
	`is_original` integer DEFAULT false NOT NULL,
	`set_name` text DEFAULT 'Set 1' NOT NULL,
	`notes` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `site_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `social_hashtags` (
	`id` text PRIMARY KEY NOT NULL,
	`tag` text NOT NULL,
	`category` text DEFAULT 'all' NOT NULL,
	`is_active` integer DEFAULT true NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `videos` (
	`id` text PRIMARY KEY NOT NULL,
	`youtube_id` text NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`description_en` text,
	`url` text NOT NULL,
	`thumbnail_url` text,
	`published_at` integer,
	`is_active` integer DEFAULT true NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `videos_youtube_id_unique` ON `videos` (`youtube_id`);--> statement-breakpoint
CREATE TABLE `voice_memos` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`audio_url` text NOT NULL,
	`duration` integer DEFAULT 0 NOT NULL,
	`key` text,
	`bpm` integer,
	`tags` text,
	`notes` text,
	`recorded_by` text,
	`linked_song_id` text,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	FOREIGN KEY (`linked_song_id`) REFERENCES `songs`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
ALTER TABLE `band_members` ADD `role_en` text;--> statement-breakpoint
ALTER TABLE `band_members` ADD `gear_sv` text;--> statement-breakpoint
ALTER TABLE `band_members` ADD `gear_en` text;--> statement-breakpoint
ALTER TABLE `band_members` ADD `favorite_chord` text;--> statement-breakpoint
ALTER TABLE `band_members` ADD `favorite_chord_en` text;--> statement-breakpoint
ALTER TABLE `band_members` ADD `weakness_sv` text;--> statement-breakpoint
ALTER TABLE `band_members` ADD `weakness_en` text;--> statement-breakpoint
ALTER TABLE `band_members` ADD `coffee_consumption` text;--> statement-breakpoint
ALTER TABLE `band_members` ADD `coffee_consumption_en` text;--> statement-breakpoint
ALTER TABLE `gallery_items` ADD `frame_style` text DEFAULT 'random';--> statement-breakpoint
ALTER TABLE `gallery_items` ADD `rotation` integer DEFAULT 0;--> statement-breakpoint
ALTER TABLE `gallery_items` ADD `is_epk` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `gallery_items` ADD `epk_title_sv` text;--> statement-breakpoint
ALTER TABLE `gallery_items` ADD `epk_title_en` text;--> statement-breakpoint
ALTER TABLE `gallery_items` ADD `epk_resolution` text;--> statement-breakpoint
ALTER TABLE `gallery_items` ADD `show_on_band_page` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `gigs` ADD `status` text DEFAULT 'upcoming';--> statement-breakpoint
ALTER TABLE `gigs` ADD `poster_url` text;--> statement-breakpoint
ALTER TABLE `gigs` ADD `setlist` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `phone` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `event_type` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `event_date` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `venue` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `street_address` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `postal_code` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `city` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `website` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `location` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `status` text DEFAULT 'unread' NOT NULL;--> statement-breakpoint
ALTER TABLE `messages` ADD `admin_notes` text;--> statement-breakpoint
ALTER TABLE `songs` ADD `lyrics_by` text;--> statement-breakpoint
ALTER TABLE `songs` ADD `music_by` text;--> statement-breakpoint
ALTER TABLE `songs` ADD `audio_url` text;--> statement-breakpoint
ALTER TABLE `songs` ADD `cover_image` text;--> statement-breakpoint
ALTER TABLE `songs` ADD `duration` integer;--> statement-breakpoint
ALTER TABLE `songs` ADD `lyrics` text;--> statement-breakpoint
ALTER TABLE `songs` ADD `lyrics_en` text;--> statement-breakpoint
ALTER TABLE `songs` ADD `chords` text;