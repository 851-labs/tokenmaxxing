CREATE TABLE `board_members` (
	`board_id` text NOT NULL,
	`user_id` text NOT NULL,
	CONSTRAINT `board_members_pk` PRIMARY KEY(`board_id`, `user_id`),
	CONSTRAINT `fk_board_members_board_id_private_boards_id_fk` FOREIGN KEY (`board_id`) REFERENCES `private_boards`(`id`) ON DELETE CASCADE,
	CONSTRAINT `fk_board_members_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE `private_boards` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`owner_id` text NOT NULL,
	`invite_code` text NOT NULL,
	CONSTRAINT `fk_private_boards_owner_id_users_id_fk` FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `board_members_user_idx` ON `board_members` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `private_boards_code_unique` ON `private_boards` (`invite_code`);