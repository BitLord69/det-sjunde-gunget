ALTER TABLE `gigs` ADD `is_free` integer DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE `gigs`
SET `is_free` = 1,
    `status` = CASE
      WHEN `date` < ((unixepoch() * 1000) - 86400000) THEN 'completed'
      ELSE 'upcoming'
    END
WHERE `status` = 'free';
