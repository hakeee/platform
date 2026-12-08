CREATE TABLE `forms_form` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`fields` text DEFAULT '[]' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`portal` integer DEFAULT false NOT NULL,
	`archived` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `forms_form_org_idx` ON `forms_form` (`org_id`);--> statement-breakpoint
CREATE TABLE `forms_request` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`form_id` integer NOT NULL,
	`about` text NOT NULL,
	`due` text,
	`status` text NOT NULL,
	`requested_by` integer,
	`submission_id` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`form_id`) REFERENCES `forms_form`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `forms_request_about_idx` ON `forms_request` (`org_id`,`about`);--> statement-breakpoint
CREATE TABLE `forms_submission` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`form_id` integer NOT NULL,
	`form_version` integer NOT NULL,
	`form_name` text NOT NULL,
	`fields` text NOT NULL,
	`about` text,
	`answers` text NOT NULL,
	`via` text NOT NULL,
	`submitted_by` integer,
	`signed_by` text,
	`hash` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`form_id`) REFERENCES `forms_form`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `forms_submission_form_idx` ON `forms_submission` (`form_id`);--> statement-breakpoint
CREATE INDEX `forms_submission_about_idx` ON `forms_submission` (`org_id`,`about`);