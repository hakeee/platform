CREATE TABLE `reports_dashboard` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`name` text NOT NULL,
	`tiles` text DEFAULT '[]' NOT NULL,
	`updated_by` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `reports_dashboard_org_idx` ON `reports_dashboard` (`org_id`);