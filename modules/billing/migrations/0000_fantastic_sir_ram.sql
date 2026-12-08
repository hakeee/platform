CREATE TABLE `billing_invoice` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`kind` text NOT NULL,
	`number` text,
	`series` text,
	`seq` integer,
	`status` text NOT NULL,
	`about` text,
	`customer` text NOT NULL,
	`issue_date` text NOT NULL,
	`taxable_date` text NOT NULL,
	`due_date` text NOT NULL,
	`currency` text NOT NULL,
	`lines` text DEFAULT '[]' NOT NULL,
	`seller` text,
	`credit_for` integer,
	`notes` text DEFAULT '' NOT NULL,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`issued_at` integer
);
--> statement-breakpoint
CREATE INDEX `billing_invoice_org_idx` ON `billing_invoice` (`org_id`,`status`);--> statement-breakpoint
CREATE INDEX `billing_invoice_about_idx` ON `billing_invoice` (`org_id`,`about`);--> statement-breakpoint
CREATE UNIQUE INDEX `billing_invoice_number_idx` ON `billing_invoice` (`org_id`,`kind`,`series`,`seq`);--> statement-breakpoint
CREATE TABLE `billing_item` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`name` text NOT NULL,
	`unit` text DEFAULT '' NOT NULL,
	`unit_price` real NOT NULL,
	`vat_rate` real NOT NULL,
	`archived` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE INDEX `billing_item_org_idx` ON `billing_item` (`org_id`);--> statement-breakpoint
CREATE TABLE `billing_payment` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`invoice_id` integer NOT NULL,
	`amount` real NOT NULL,
	`date` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`recorded_by` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`invoice_id`) REFERENCES `billing_invoice`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `billing_payment_invoice_idx` ON `billing_payment` (`invoice_id`);--> statement-breakpoint
CREATE TABLE `billing_settings` (
	`org_id` integer PRIMARY KEY NOT NULL,
	`data` text NOT NULL
);
