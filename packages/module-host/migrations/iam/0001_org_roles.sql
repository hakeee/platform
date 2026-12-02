CREATE TABLE `iam_org_role` (
	`user_id` integer NOT NULL,
	`org_id` integer NOT NULL,
	`role` text NOT NULL,
	PRIMARY KEY(`user_id`, `org_id`, `role`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`role`) REFERENCES `iam_role`(`name`) ON UPDATE no action ON DELETE no action
);
