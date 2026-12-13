CREATE TABLE `capture_entry` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`user_id` integer NOT NULL,
	`client_id` text,
	`kind` text NOT NULL,
	`text` blob NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`captured_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `capture_entry_user_idx` ON `capture_entry` (`org_id`,`user_id`,`status`);--> statement-breakpoint
CREATE UNIQUE INDEX `capture_entry_client_idx` ON `capture_entry` (`user_id`,`client_id`);--> statement-breakpoint
CREATE TABLE `capture_key` (
	`user_id` integer PRIMARY KEY NOT NULL,
	`public_key` blob NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `capture_sealed` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`user_id` integer NOT NULL,
	`client_id` text NOT NULL,
	`sealed` blob NOT NULL,
	`received_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `capture_sealed_client_idx` ON `capture_sealed` (`user_id`,`client_id`);