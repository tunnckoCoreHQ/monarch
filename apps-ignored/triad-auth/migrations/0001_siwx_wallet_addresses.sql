CREATE TABLE `walletDisclosure` (
	`id` text PRIMARY KEY NOT NULL,
	`userId` text NOT NULL,
	`clientId` text NOT NULL,
	`address` text NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `walletDisclosure_userId_idx` ON `walletDisclosure` (`userId`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_walletAddress` (
	`id` text PRIMARY KEY NOT NULL,
	`userId` text NOT NULL,
	`address` text NOT NULL,
	`chainId` text NOT NULL,
	`createdAt` integer NOT NULL,
	FOREIGN KEY (`userId`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_walletAddress`("id", "userId", "address", "chainId", "createdAt") SELECT "id", "userId", "address", 'eip155:' || "chainId", "createdAt" FROM `walletAddress`;--> statement-breakpoint
DROP TABLE `walletAddress`;--> statement-breakpoint
ALTER TABLE `__new_walletAddress` RENAME TO `walletAddress`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `walletAddress_userId_idx` ON `walletAddress` (`userId`);--> statement-breakpoint
CREATE UNIQUE INDEX `account_providerId_accountId_uidx` ON `account` (`providerId`,`accountId`);