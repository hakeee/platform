# @hakeee/app-kit

What an app's server needs around its modules, so a new app starts with it instead of copying the last one's. HodnyPes runs on it.

| Import | What |
|---|---|
| `./config` | `accountsConfig(env)`: the settings from the environment, refusing unsafe ones in production; `originsOf`, `backgroundWork` |
| `./accounts` | `accountsIdentity(config, { name })`: logins with a second step, invites, vaults, on a database file that stays |
| | With `SIGNUP=open` (or `accountsConfig(env, { signup: "open" })`) anyone makes their own account on the login page; give them a role with IAM's `defaultRoles`, and make the owner's with `create-root` before anyone can reach the address (`hasAccounts` says whether there is one) |
| | With `accountsConfig(env, { mfa: "optional" })` the second step is each person's choice, in production too: they set one up on their Security page, and whoever has one is asked for it. `MFA_REQUIRED=all` makes it required again; an app that leaves `mfa` out requires it, and `MFA_REQUIRED=off` only works there outside production |
| `./local` | `localIdentity(config, { name })`: no login, one person on their own machine, for development. Refuses production and a database with real accounts; listen on 127.0.0.1 only |
| `./identity` | `Identity`, the interface both real accounts and an app's own demo implement; `cookie` |
| `./mail` | `ACCOUNT_TEMPLATES` and `createMail`: invites, one-time links, security notices and notifications through messaging's outbox, in English and Czech; `mailTemplate` for the app's own; `mailTransport(env)` |
| `./commands` | `runCommand`: `create-root`, `reset-mfa`, `reset-password`, `backup`, `migrate` and the app's own |
| `./build` | `serverBuild({ dir, scopes })`: a Vite config that makes `dist-server/`, which needs no checkout. Building does: apps link this repo |
| `nix/` | `module.nix` (`services.<name>`: systemd, Caddy, a pilot release, backups with a restore check), `package.nix`, `platform.nix` |

The settings are listed at the top of `src/config.ts` and `src/mail.ts`.

## A new app

Beside `../platform`, with the app in `app/` and `server/main.ts` and `server/cli.ts` in it. `createApp({ identity })`:

1. builds the module-host with the app's modules: IAM on `identity.accounts`, and `...identity.host`
2. lets account emails out whatever their reader may do, or someone without a role never gets a password link:
   `authorize: (caller, action, resource) => mail.may(caller, action) || iam.authorize(caller, action, resource)`
3. mounts `identity.mount(app, { iam, audit, mail, canMail })` and, around what needs a login, `identity.protect(scope)`

`src/app-kit.test.ts` has a whole one in 60 lines.

```ts
// server/cli.ts
await runCommand({
  name: "shop",
  config: accountsConfig,
  identity: (config) => accountsIdentity(config, { name: "Shop" }),
  open: (identity) => createApp({ identity, background: false }), // no timers, no mail
});
```

```ts
// vite.server.config.ts
export default serverBuild({ dir: import.meta.dirname, scopes: ["shop"] });
```

## On a server

In the app's flake (HodnyPes's `flake.nix` is a whole one). `platform` is this repo as an input with `flake = false`:

```nix
kit = "${platform}/packages/app-kit/nix";
platform-tree = pkgs.callPackage "${kit}/platform.nix" { src = platform; hash = "…"; };
shop = pkgs.callPackage "${kit}/package.nix" { name = "shop"; description = "…"; inherit version src; platform = platform-tree; hash = "…"; };
nixosModules.shop = import "${kit}/module.nix" { inherit self; name = "shop"; title = "Shop"; port = 3310; apiPaths = [ "/orders/*" ]; };
```

Two apps on one server need different `port`s (a pilot takes the one after it), and `caddy.serverTimeouts = false` in all but one:
Caddy refuses a second global `servers` block.
