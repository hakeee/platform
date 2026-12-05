CREATE TABLE `ai_prompt` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`owner_id` integer,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`system` text NOT NULL,
	`knowledge` integer DEFAULT false NOT NULL,
	`knowledge_tags` text DEFAULT '[]' NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ai_prompt_org_idx` ON `ai_prompt` (`org_id`,`owner_id`);