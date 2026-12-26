CREATE TABLE `billing_logo` (
	`org_id` integer PRIMARY KEY NOT NULL,
	`mime_type` text NOT NULL,
	`data` blob NOT NULL
);
--> statement-breakpoint
ALTER TABLE `billing_invoice` ADD `sent_at` integer;--> statement-breakpoint
ALTER TABLE `billing_invoice` ADD `sent_to` text;