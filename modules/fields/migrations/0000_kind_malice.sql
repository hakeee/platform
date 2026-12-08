CREATE TABLE `fields_definition` (
	`org_id` integer NOT NULL,
	`type` text NOT NULL,
	`fields` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`org_id`, `type`)
);
--> statement-breakpoint
CREATE TABLE `fields_value` (
	`org_id` integer NOT NULL,
	`ref` text NOT NULL,
	`values` text NOT NULL,
	`updated_at` integer NOT NULL,
	`updated_by` integer,
	PRIMARY KEY(`org_id`, `ref`)
);
