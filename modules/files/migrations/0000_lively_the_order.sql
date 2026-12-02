CREATE TABLE `files_file` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`name` text NOT NULL,
	`mime_type` text NOT NULL,
	`size` integer NOT NULL,
	`sha256` text NOT NULL,
	`uploaded_by` integer,
	`archived` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `files_file_org_idx` ON `files_file` (`org_id`);--> statement-breakpoint
CREATE INDEX `files_file_hash_idx` ON `files_file` (`org_id`,`sha256`);--> statement-breakpoint
CREATE TABLE `files_link` (
	`file_id` integer NOT NULL,
	`org_id` integer NOT NULL,
	`ref` text NOT NULL,
	PRIMARY KEY(`file_id`, `ref`),
	FOREIGN KEY (`file_id`) REFERENCES `files_file`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `files_link_ref_idx` ON `files_link` (`ref`);