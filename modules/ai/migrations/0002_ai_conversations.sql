CREATE TABLE `ai_conversation` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`title` text NOT NULL,
	`prompt` text NOT NULL,
	`context` text DEFAULT '[]' NOT NULL,
	`messages` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ai_conversation_user_idx` ON `ai_conversation` (`org_id`,`user_id`,`updated_at`);