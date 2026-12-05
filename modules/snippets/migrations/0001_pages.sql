CREATE TABLE `snippets_favorite` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`snippet_id` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`snippet_id`) REFERENCES `snippets_snippet`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `snippets_favorite_unique` ON `snippets_favorite` (`org_id`,`user_id`,`snippet_id`);--> statement-breakpoint
ALTER TABLE `snippets_snippet` ADD `parent_id` integer;--> statement-breakpoint
ALTER TABLE `snippets_snippet` ADD `icon` text;--> statement-breakpoint
ALTER TABLE `snippets_snippet` ADD `content` text;--> statement-breakpoint
ALTER TABLE `snippets_snippet` ADD `updated_by` integer;--> statement-breakpoint
CREATE INDEX `snippets_snippet_parent_idx` ON `snippets_snippet` (`parent_id`);