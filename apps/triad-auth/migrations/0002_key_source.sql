CREATE TABLE `keyEvent` (
	`id` text PRIMARY KEY NOT NULL,
	`accountId` text NOT NULL,
	`sequence` integer NOT NULL,
	`event` text NOT NULL,
	`digest` text NOT NULL,
	`signature` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `keyEvent_accountId_sequence_uidx` ON `keyEvent` (`accountId`,`sequence`);
--> statement-breakpoint
ALTER TABLE `user` ADD `keySourceId` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `user_keySourceId_unique` ON `user` (`keySourceId`);--> statement-breakpoint
CREATE TRIGGER `keyEvent_end_sessions`
AFTER INSERT ON `keyEvent`
WHEN json_extract(NEW.`event`, '$.kind') = 'deactivation'
BEGIN
  DELETE FROM `session`
  WHERE `userId` = (SELECT `id` FROM `user` WHERE `keySourceId` = NEW.`accountId`);
END;
--> statement-breakpoint
CREATE TRIGGER `session_refuse_deactivated_key`
BEFORE INSERT ON `session`
WHEN (
  SELECT json_extract(`keyEvent`.`event`, '$.kind')
  FROM `keyEvent`
  WHERE `keyEvent`.`accountId` = (SELECT `keySourceId` FROM `user` WHERE `id` = NEW.`userId`)
  ORDER BY `keyEvent`.`sequence` DESC
  LIMIT 1
) = 'deactivation'
BEGIN
  SELECT RAISE(ABORT, 'Deactivated Key Identity Source');
END;
