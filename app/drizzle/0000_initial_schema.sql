CREATE TABLE IF NOT EXISTS `events` (
	`id` text PRIMARY KEY NOT NULL,
	`receptions` text NOT NULL,
	`content` text NOT NULL,
	`location` text,
	`spinEvent` text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sync_state` (
	`slot` integer PRIMARY KEY NOT NULL,
	`seconds` integer NOT NULL,
	`nanoseconds` integer NOT NULL
);
