CREATE TABLE `activity_comment` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`target` text NOT NULL,
	`parent_id` integer,
	`author_id` integer,
	`text` text NOT NULL,
	`mentions` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`edited_at` integer
);
--> statement-breakpoint
CREATE INDEX `activity_comment_target_idx` ON `activity_comment` (`org_id`,`target`);--> statement-breakpoint
CREATE TABLE `activity_entry` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`target` text NOT NULL,
	`source` text NOT NULL,
	`payload` text NOT NULL,
	`actor_id` integer,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `activity_entry_target_idx` ON `activity_entry` (`org_id`,`target`,`at`);