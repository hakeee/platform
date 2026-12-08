CREATE TABLE `time_entry` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`date` text NOT NULL,
	`minutes` integer NOT NULL,
	`about` text,
	`note` text DEFAULT '' NOT NULL,
	`billable` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `time_entry_user_idx` ON `time_entry` (`org_id`,`user_id`,`date`);--> statement-breakpoint
CREATE INDEX `time_entry_about_idx` ON `time_entry` (`org_id`,`about`);--> statement-breakpoint
CREATE TABLE `time_timer` (
	`org_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`started_at` integer NOT NULL,
	`about` text,
	`note` text DEFAULT '' NOT NULL,
	`billable` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`org_id`, `user_id`)
);
