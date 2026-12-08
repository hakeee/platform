CREATE TABLE `push_preference` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`kind` text NOT NULL,
	`inbox` integer NOT NULL,
	`push` integer NOT NULL,
	`email` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `push_preference_unique` ON `push_preference` (`org_id`,`user_id`,`kind`);--> statement-breakpoint
CREATE TABLE `push_quiet` (
	`user_id` integer PRIMARY KEY NOT NULL,
	`from` text NOT NULL,
	`to` text NOT NULL,
	`time_zone` text NOT NULL
);
