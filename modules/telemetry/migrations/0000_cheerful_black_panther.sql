CREATE TABLE `telemetry_saved` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`name` text NOT NULL,
	`signal` text NOT NULL,
	`query` text NOT NULL,
	`by` text,
	`alert_measure` text,
	`alert_above` real,
	`alert_window` text,
	`state` text DEFAULT 'ok' NOT NULL,
	`last_value` real,
	`checked_at` integer,
	`fired_at` integer,
	`created_by` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `telemetry_saved_org_idx` ON `telemetry_saved` (`org_id`);