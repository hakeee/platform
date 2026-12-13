CREATE TABLE `attune_item` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`user_id` integer NOT NULL,
	`kind` text NOT NULL,
	`surface` text NOT NULL,
	`status` text NOT NULL,
	`origin` text NOT NULL,
	`payload` blob NOT NULL,
	`snoozes` integer DEFAULT 0 NOT NULL,
	`not_before` integer,
	`created_at` integer NOT NULL,
	`proposed_at` integer,
	`decided_at` integer,
	`accepted_at` integer
);
--> statement-breakpoint
CREATE INDEX `attune_item_user_idx` ON `attune_item` (`org_id`,`user_id`,`status`);--> statement-breakpoint
CREATE TABLE `attune_person` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`user_id` integer NOT NULL,
	`data` blob,
	`first_day` text,
	`paused` integer DEFAULT false NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `attune_person_user_idx` ON `attune_person` (`org_id`,`user_id`);