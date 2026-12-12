ALTER TABLE `user_session` DROP COLUMN `session_id`;--> statement-breakpoint
ALTER TABLE `user_session` ADD `sid` text;--> statement-breakpoint
CREATE INDEX `user_session_sid_idx` ON `user_session` (`sid`);
