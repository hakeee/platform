CREATE TABLE `auth_attempt_bucket` (
	`bucket` text NOT NULL,
	`key` text NOT NULL,
	`count` integer NOT NULL,
	`reset_at` integer NOT NULL,
	`strikes` integer DEFAULT 0 NOT NULL,
	`strike_until` integer,
	PRIMARY KEY(`bucket`, `key`)
);
