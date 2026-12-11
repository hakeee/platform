CREATE INDEX `auth_attempt_bucket_reset_idx` ON `auth_attempt_bucket` (`reset_at`);--> statement-breakpoint
CREATE INDEX `auth_attempt_bucket_strike_idx` ON `auth_attempt_bucket` (`strike_until`);--> statement-breakpoint
CREATE INDEX `revoked_session_revoked_idx` ON `revoked_session` (`revoked_at`);--> statement-breakpoint
CREATE INDEX `user_api_token_user_idx` ON `user_api_token` (`user_id`);--> statement-breakpoint
CREATE INDEX `user_email_token_user_kind_idx` ON `user_email_token` (`user_id`,`kind`);--> statement-breakpoint
CREATE INDEX `user_identity_user_provider_idx` ON `user_identity` (`user_id`,`provider`);--> statement-breakpoint
CREATE INDEX `user_identity_provider_issuer_subject_idx` ON `user_identity` (`provider`,`issuer`,`subject`);--> statement-breakpoint
CREATE INDEX `user_invite_user_idx` ON `user_invite` (`user_id`);--> statement-breakpoint
CREATE INDEX `user_mfa_factor_user_idx` ON `user_mfa_factor` (`user_id`);--> statement-breakpoint
CREATE INDEX `user_mfa_factor_credential_idx` ON `user_mfa_factor` (`credential_id`);--> statement-breakpoint
CREATE INDEX `user_session_user_idx` ON `user_session` (`user_id`,`revoked_at`,`last_seen_at`);--> statement-breakpoint
CREATE INDEX `user_session_expires_idx` ON `user_session` (`expires_at`);--> statement-breakpoint
CREATE INDEX `vault_unlock_method_user_method_idx` ON `vault_unlock_method` (`user_id`,`method`);--> statement-breakpoint
CREATE INDEX `vault_unlock_method_credential_idx` ON `vault_unlock_method` (`credential_id`);