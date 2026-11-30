CREATE TABLE `notes_note` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`target` text NOT NULL,
	`author_id` integer,
	`visibility` text NOT NULL,
	`status` text DEFAULT 'final' NOT NULL,
	`author_shown` integer DEFAULT true NOT NULL,
	`text` text,
	`ciphertext` blob,
	`snippet_ids` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`sent_at` integer
);
--> statement-breakpoint
CREATE INDEX `notes_note_target_idx` ON `notes_note` (`org_id`,`target`);--> statement-breakpoint
CREATE INDEX `notes_note_author_idx` ON `notes_note` (`author_id`);