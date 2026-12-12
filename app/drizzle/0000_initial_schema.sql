CREATE TABLE IF NOT EXISTS `approval` (
	`uid` text PRIMARY KEY NOT NULL,
	`showTestMessages` integer DEFAULT true NOT NULL,
	`showVajaMessages` integer DEFAULT true NOT NULL,
	`disabledRegions` text DEFAULT '[]' NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`receptions` text NOT NULL,
	`function` integer NOT NULL,
	`type` text NOT NULL,
	`content` text NOT NULL,
	`location` text,
	`spinEventId` text,
	`spinMatchStatus` text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `spin_events` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`eventAt` text NOT NULL,
	`municipality` text,
	`category` text,
	`reportedAtLocal` text,
	`latitude` real,
	`longitude` real
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `sync_state` (
	`slot` integer PRIMARY KEY NOT NULL,
	`initialized` integer DEFAULT false NOT NULL,
	`seconds` integer DEFAULT 0 NOT NULL,
	`nanoseconds` integer DEFAULT 0 NOT NULL,
	CONSTRAINT "single_slot" CHECK("sync_state"."slot" = 1)
);
