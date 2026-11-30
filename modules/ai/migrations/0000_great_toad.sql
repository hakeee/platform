CREATE TABLE `ai_setting` (
	`org_id` integer PRIMARY KEY NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`allow_cloud` integer DEFAULT false NOT NULL,
	`consent_by` integer,
	`consent_at` integer,
	`consent_text` text
);
--> statement-breakpoint
CREATE TABLE `ai_usage` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`user_id` integer,
	`task` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`kind` text NOT NULL,
	`ms` integer NOT NULL,
	`input_chars` integer NOT NULL,
	`output_chars` integer NOT NULL,
	`ok` integer NOT NULL,
	`error` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ai_usage_org_idx` ON `ai_usage` (`org_id`,`created_at`);