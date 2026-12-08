CREATE TABLE `portal_link` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`subject` text NOT NULL,
	`token_hash` text NOT NULL,
	`sent_to` text NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`used_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `portal_link_token_hash_unique` ON `portal_link` (`token_hash`);--> statement-breakpoint
CREATE INDEX `portal_link_subject_idx` ON `portal_link` (`org_id`,`subject`);--> statement-breakpoint
CREATE TABLE `portal_session` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`subject` text NOT NULL,
	`token_hash` text NOT NULL,
	`link_id` integer,
	`created_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`ended_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `portal_session_token_hash_unique` ON `portal_session` (`token_hash`);--> statement-breakpoint
CREATE INDEX `portal_session_subject_idx` ON `portal_session` (`org_id`,`subject`);