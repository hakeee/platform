CREATE TABLE `orgs_division` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`name` text NOT NULL,
	`color` text,
	`sort` integer DEFAULT 0 NOT NULL,
	`archived` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `orgs_org`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `orgs_division_org_idx` ON `orgs_division` (`org_id`);--> statement-breakpoint
CREATE TABLE `orgs_member` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`attributes` text DEFAULT '{}' NOT NULL,
	`active_from` text,
	`active_to` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`org_id`) REFERENCES `orgs_org`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `orgs_member_org_user_idx` ON `orgs_member` (`org_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `orgs_member_user_idx` ON `orgs_member` (`user_id`);--> statement-breakpoint
CREATE TABLE `orgs_member_division` (
	`member_id` integer NOT NULL,
	`org_id` integer NOT NULL,
	`division_id` integer NOT NULL,
	PRIMARY KEY(`member_id`, `division_id`),
	FOREIGN KEY (`member_id`) REFERENCES `orgs_member`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`division_id`) REFERENCES `orgs_division`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `orgs_org` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'org' NOT NULL,
	`settings` text DEFAULT '{}' NOT NULL,
	`archived` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `orgs_org_slug_unique` ON `orgs_org` (`slug`);