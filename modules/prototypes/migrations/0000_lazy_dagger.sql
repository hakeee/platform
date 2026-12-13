CREATE TABLE `prototypes_activity` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`user_id` integer NOT NULL,
	`prototype_id` integer NOT NULL,
	`op` text NOT NULL,
	`outcome` text NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `prototypes_activity_idx` ON `prototypes_activity` (`prototype_id`,`at`);--> statement-breakpoint
CREATE TABLE `prototypes_data` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`user_id` integer NOT NULL,
	`prototype_id` integer NOT NULL,
	`key` text NOT NULL,
	`value` blob NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `prototypes_data_key_idx` ON `prototypes_data` (`prototype_id`,`key`);--> statement-breakpoint
CREATE TABLE `prototypes_prototype` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`user_id` integer NOT NULL,
	`status` text NOT NULL,
	`origin` text NOT NULL,
	`tier` text DEFAULT 'bundle' NOT NULL,
	`payload` blob NOT NULL,
	`idea_ids` text DEFAULT '[]' NOT NULL,
	`installed` text DEFAULT '{}' NOT NULL,
	`grants` text DEFAULT '[]' NOT NULL,
	`code_hash` text,
	`replaces_id` integer,
	`template_id` integer,
	`created_at` integer NOT NULL,
	`installed_at` integer,
	`removed_at` integer,
	`last_used_at` integer,
	`last_used_day` text,
	`used_days` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `prototypes_prototype_user_idx` ON `prototypes_prototype` (`org_id`,`user_id`,`status`);--> statement-breakpoint
CREATE TABLE `prototypes_reminder` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`user_id` integer NOT NULL,
	`prototype_id` integer NOT NULL,
	`text` blob NOT NULL,
	`weekdays` text NOT NULL,
	`time` text NOT NULL,
	`time_zone` text NOT NULL,
	`done_at` integer,
	`sent_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `prototypes_reminder_user_idx` ON `prototypes_reminder` (`org_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `prototypes_settings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`user_id` integer NOT NULL,
	`own_base_url` text,
	`own_model` text,
	`own_key` blob,
	`own_for` text DEFAULT 'code' NOT NULL,
	`monthly_tokens` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `prototypes_settings_user_idx` ON `prototypes_settings` (`org_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `prototypes_share` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`user_id` integer NOT NULL,
	`prototype_id` integer NOT NULL,
	`status` text NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`spec` text NOT NULL,
	`idea` text,
	`credit_user_id` integer,
	`code_hash` text,
	`note` text,
	`created_at` integer NOT NULL,
	`decided_at` integer,
	`decided_by` integer
);
--> statement-breakpoint
CREATE INDEX `prototypes_share_idx` ON `prototypes_share` (`org_id`,`status`);--> statement-breakpoint
CREATE TABLE `prototypes_template` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`share_id` integer NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`spec` text NOT NULL,
	`code_hash` text,
	`credit_user_id` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `prototypes_template_idx` ON `prototypes_template` (`org_id`);--> statement-breakpoint
CREATE TABLE `prototypes_usage` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`user_id` integer NOT NULL,
	`month` text NOT NULL,
	`tokens` integer DEFAULT 0 NOT NULL,
	`own_tokens` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `prototypes_usage_idx` ON `prototypes_usage` (`org_id`,`user_id`,`month`);