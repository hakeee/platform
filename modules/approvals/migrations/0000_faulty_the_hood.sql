CREATE TABLE `approvals_request` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`kind` text,
	`about` text,
	`title` text NOT NULL,
	`details` text DEFAULT '' NOT NULL,
	`requested_by` integer NOT NULL,
	`mode` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`decided_at` integer
);
--> statement-breakpoint
CREATE INDEX `approvals_request_org_idx` ON `approvals_request` (`org_id`,`status`);--> statement-breakpoint
CREATE INDEX `approvals_request_about_idx` ON `approvals_request` (`org_id`,`about`);--> statement-breakpoint
CREATE TABLE `approvals_step` (
	`org_id` integer NOT NULL,
	`request_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`decision` text,
	`comment` text DEFAULT '' NOT NULL,
	`decided_at` integer,
	PRIMARY KEY(`request_id`, `user_id`)
);
--> statement-breakpoint
CREATE INDEX `approvals_step_user_idx` ON `approvals_step` (`org_id`,`user_id`);