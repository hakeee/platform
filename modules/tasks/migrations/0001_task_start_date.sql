ALTER TABLE `tasks_task` ADD `start_date` text;--> statement-breakpoint
UPDATE `tasks_task` SET `start_date` = strftime('%Y-%m-%d', `created_at` / 1000, 'unixepoch') WHERE `start_date` IS NULL;
