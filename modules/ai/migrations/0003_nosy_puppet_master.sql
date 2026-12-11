ALTER TABLE `ai_setting` ADD `disabled_tasks` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_setting` ADD `disabled_sources` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_setting` ADD `subjects` text DEFAULT 'optIn' NOT NULL;