// Ready-made auth screens for platform apps (vault-service + module-host).
// Needs @hakeee/vault-service-react, @hakeee/module-host and
// @tanstack/react-query; the core `@hakeee/ui` entry needs none of them.
export { PlatformApp, type AccountActions, type PlatformAppProps } from "./PlatformApp.js";
export { ChangePasswordScreen, LoginScreen, RememberedLogin } from "./Login.js";
export { LockedNotice, UnlockProvider, useUnlock, type VaultInfo } from "./Unlock.js";
export { ApiTokensCard, EmailCard, LoginPasswordCard, PassphraseCard, PasskeysCard, RecoveryKeyCard, SecurityPage, SessionsCard } from "./Security.js";
export { AddPasskey } from "./AddPasskey.js";
export { InviteScreen, inviteTokenFrom } from "./Invite.js";
export {
  EmailChangeScreen,
  EmailLoginScreen,
  ResetPasswordScreen,
  VerifyEmailScreen,
  emailChangeTokenFrom,
  emailLoginTokenFrom,
  emailVerificationTokenFrom,
  passwordResetTokenFrom,
} from "./EmailLink.js";
export { MfaSetupScreen, MfaVerifyScreen, RecoveryCodes, TwoStepLoginCard } from "./TwoStep.js";
export { QrCode } from "../components/QrCode.js";
