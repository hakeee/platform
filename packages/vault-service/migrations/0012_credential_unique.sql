DROP INDEX `user_identity_provider_issuer_subject_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `user_identity_provider_issuer_subject_unique` ON `user_identity` (`provider`,`issuer`,`subject`);--> statement-breakpoint
DROP INDEX `user_mfa_factor_credential_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `user_mfa_factor_credential_unique` ON `user_mfa_factor` (`credential_id`);--> statement-breakpoint
DROP INDEX `vault_unlock_method_credential_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `vault_unlock_method_credential_unique` ON `vault_unlock_method` (`credential_id`);