CREATE TABLE `bookings_booking` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`resource_id` integer NOT NULL,
	`series_id` integer,
	`date` text NOT NULL,
	`time` text NOT NULL,
	`duration_minutes` integer NOT NULL,
	`starts_at` integer NOT NULL,
	`ends_at` integer NOT NULL,
	`title` text NOT NULL,
	`notes` text DEFAULT '' NOT NULL,
	`about` text,
	`people` text DEFAULT '[]' NOT NULL,
	`status` text NOT NULL,
	`booked_by` integer,
	`created_at` integer NOT NULL,
	`cancelled_at` integer,
	FOREIGN KEY (`resource_id`) REFERENCES `bookings_resource`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `bookings_booking_resource_idx` ON `bookings_booking` (`resource_id`,`date`);--> statement-breakpoint
CREATE INDEX `bookings_booking_org_idx` ON `bookings_booking` (`org_id`,`starts_at`);--> statement-breakpoint
CREATE INDEX `bookings_booking_about_idx` ON `bookings_booking` (`about`);--> statement-breakpoint
CREATE TABLE `bookings_resource` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT '' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`capacity` integer DEFAULT 1 NOT NULL,
	`open` text NOT NULL,
	`color` text,
	`archived` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `bookings_resource_org_idx` ON `bookings_resource` (`org_id`);