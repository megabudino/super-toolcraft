CREATE TABLE `app_presets` (
	`user_id` text NOT NULL,
	`app_slug` text NOT NULL,
	`name` text NOT NULL,
	`values` text NOT NULL,
	`created_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	`updated_at` integer DEFAULT (unixepoch() * 1000) NOT NULL,
	PRIMARY KEY(`user_id`, `app_slug`, `name`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
