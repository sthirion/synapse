CREATE TABLE `participants` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`nickname` text NOT NULL,
	`nickname_key` text NOT NULL,
	`token_hash` text NOT NULL,
	`status` text NOT NULL,
	`joined_at` integer NOT NULL,
	`removed_at` integer,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "participants_status_check" CHECK("participants"."status" IN ('active', 'removed'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `participants_token_hash_unique` ON `participants` (`token_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `participants_session_nickname_unique` ON `participants` (`session_id`,`nickname_key`);--> statement-breakpoint
CREATE INDEX `participants_session_status_idx` ON `participants` (`session_id`,`status`);--> statement-breakpoint
CREATE TABLE `responses` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`slide_id` text NOT NULL,
	`participant_id` text NOT NULL,
	`payload` text NOT NULL,
	`score` integer,
	`submitted_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`participant_id`) REFERENCES `participants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `responses_participant_slide_unique` ON `responses` (`participant_id`,`slide_id`);--> statement-breakpoint
CREATE INDEX `responses_session_slide_idx` ON `responses` (`session_id`,`slide_id`);--> statement-breakpoint
CREATE TABLE `session_images` (
	`session_id` text NOT NULL,
	`image_id` text NOT NULL,
	PRIMARY KEY(`session_id`, `image_id`),
	FOREIGN KEY (`session_id`) REFERENCES `sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`image_id`) REFERENCES `images`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `session_images_image_id_idx` ON `session_images` (`image_id`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`presentation_id` text,
	`host_user_id` text,
	`mode` text NOT NULL,
	`status` text NOT NULL,
	`join_code` text,
	`title` text NOT NULL,
	`content_snapshot` text NOT NULL,
	`state` text NOT NULL,
	`display_token_hash` text,
	`started_at` integer NOT NULL,
	`ended_at` integer,
	`ended_reason` text,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`presentation_id`) REFERENCES `presentations`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`host_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "sessions_mode_check" CHECK("sessions"."mode" IN ('live', 'self_paced')),
	CONSTRAINT "sessions_status_check" CHECK("sessions"."status" IN ('lobby', 'live', 'ended')),
	CONSTRAINT "sessions_ended_reason_check" CHECK("sessions"."ended_reason" IN ('host', 'host_absent', 'max_duration'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_active_join_code_unique` ON `sessions` (`join_code`) WHERE "sessions"."status" != 'ended';--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_active_presentation_unique` ON `sessions` (`presentation_id`) WHERE "sessions"."status" != 'ended';--> statement-breakpoint
CREATE INDEX `sessions_workspace_status_idx` ON `sessions` (`workspace_id`,`status`);--> statement-breakpoint
CREATE INDEX `sessions_presentation_id_idx` ON `sessions` (`presentation_id`);--> statement-breakpoint
CREATE INDEX `sessions_host_user_id_idx` ON `sessions` (`host_user_id`);