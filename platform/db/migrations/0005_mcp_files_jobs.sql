CREATE TABLE `mcp_files` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`mime_type` text NOT NULL,
	`data` blob NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mcp_files_expires_idx` ON `mcp_files` (`expires_at`);--> statement-breakpoint
CREATE TABLE `mcp_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`tool` text NOT NULL,
	`status` text NOT NULL,
	`progress` integer,
	`message` text,
	`result` text,
	`is_error` integer DEFAULT false NOT NULL,
	`max_ms` integer NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `mcp_jobs_user_idx` ON `mcp_jobs` (`user_id`,`status`);--> statement-breakpoint
CREATE INDEX `mcp_jobs_expires_idx` ON `mcp_jobs` (`expires_at`);