CREATE TABLE `tasks_dependency` (
	`org_id` integer NOT NULL,
	`task_id` integer NOT NULL,
	`blocked_by` integer NOT NULL,
	PRIMARY KEY(`task_id`, `blocked_by`),
	FOREIGN KEY (`task_id`) REFERENCES `tasks_task`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`blocked_by`) REFERENCES `tasks_task`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `tasks_dependency_blocker_idx` ON `tasks_dependency` (`blocked_by`);