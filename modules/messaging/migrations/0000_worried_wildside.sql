CREATE TABLE `messaging_attachment` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`message_id` integer NOT NULL,
	`org_id` integer NOT NULL,
	`filename` text NOT NULL,
	`content_type` text NOT NULL,
	`data` blob NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messaging_message`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `messaging_attachment_message_idx` ON `messaging_attachment` (`message_id`);--> statement-breakpoint
CREATE TABLE `messaging_message` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`to` text NOT NULL,
	`to_name` text,
	`from_address` text,
	`reply_to` text,
	`subject` text NOT NULL,
	`text` text NOT NULL,
	`language` text NOT NULL,
	`template` text NOT NULL,
	`ref` text,
	`subject_ref` text,
	`status` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`error` text,
	`next_attempt_at` integer,
	`secrets` text,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`sent_at` integer
);
--> statement-breakpoint
CREATE INDEX `messaging_message_org_idx` ON `messaging_message` (`org_id`,`status`);--> statement-breakpoint
CREATE INDEX `messaging_message_subject_idx` ON `messaging_message` (`subject_ref`);--> statement-breakpoint
CREATE INDEX `messaging_message_ref_idx` ON `messaging_message` (`ref`);--> statement-breakpoint
CREATE TABLE `messaging_template` (
	`org_id` integer DEFAULT 0 NOT NULL,
	`key` text NOT NULL,
	`language` text NOT NULL,
	`subject` text NOT NULL,
	`body` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`org_id`, `key`, `language`)
);
