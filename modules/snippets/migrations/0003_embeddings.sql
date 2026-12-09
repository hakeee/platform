CREATE TABLE `snippets_embedding` (
	`org_id` integer,
	`snippet_id` integer NOT NULL,
	`model` text NOT NULL,
	`hash` text NOT NULL,
	`vector` blob NOT NULL,
	PRIMARY KEY(`snippet_id`, `model`, `hash`),
	FOREIGN KEY (`snippet_id`) REFERENCES `snippets_snippet`(`id`) ON UPDATE no action ON DELETE cascade
);
