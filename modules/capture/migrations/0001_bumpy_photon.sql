CREATE TABLE `capture_received` (
	`user_id` integer NOT NULL,
	`client_id` text NOT NULL,
	`received_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `capture_received_client_idx` ON `capture_received` (`user_id`,`client_id`);--> statement-breakpoint
CREATE INDEX `capture_received_at_idx` ON `capture_received` (`received_at`);