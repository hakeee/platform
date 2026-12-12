# Security policy

Report vulnerabilities through GitHub's private vulnerability reporting
for this repository ("Report a vulnerability" under the Security tab) —
never in a public issue, and never with a working exploit against a
deployed instance you don't own.

What to include: affected package and version/tag, the vulnerable code path
(file and line if you have it), a minimal reproduction, and the impact you
believe it has. Auth and vault code (`packages/vault-service`,
`packages/module-host`, `packages/ui/src/auth`) is the sensitive surface;
the security audits of 2026-12-12 in `packages/vault-service/AUTH.md` list
what was already found and fixed, and what remains tracked — please check
there before reporting something already on the list.

Supported versions: the latest release tag of each package
(`<name>-v<version>`); releases are immutable (never replaced), so fixes
land in new tags. Security fixes are prioritised for the latest tag of
each package; there is no backport promise for older tags.
