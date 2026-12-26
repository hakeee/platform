ALTER TABLE `calendar_feed` ADD `name` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `calendar_feed` ADD `parts` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
-- A link of one kind (0.1) becomes one part; the kind's parameter is a pick of the field `param`.
UPDATE `calendar_feed` SET `name` = `kind`, `parts` = json_array(json_object('source', `kind`, 'picks', json(CASE WHEN `param` = '' THEN '{}' ELSE json_object('param', json_array(`param`)) END)));
