CREATE TABLE `collections_collection` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`owner_id` integer NOT NULL,
	`name` text NOT NULL,
	`fields` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `collections_collection_owner_idx` ON `collections_collection` (`org_id`,`owner_id`);--> statement-breakpoint
CREATE TABLE `collections_entry` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`org_id` integer DEFAULT 0 NOT NULL,
	`collection_id` integer NOT NULL,
	`owner_id` integer NOT NULL,
	`values` blob NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections_collection`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `collections_entry_collection_idx` ON `collections_entry` (`org_id`,`collection_id`,`created_at`);