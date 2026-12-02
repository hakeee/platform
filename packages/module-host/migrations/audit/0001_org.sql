ALTER TABLE `audit_event` ADD `org_id` integer;--> statement-breakpoint
CREATE INDEX `audit_event_org_idx` ON `audit_event` (`org_id`);