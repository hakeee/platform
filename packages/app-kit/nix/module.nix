# An app's NixOS module, services.<name>: the server as a hardened systemd service, Caddy in front (TLS, the web app, one
# origin), a pilot release beside it, and optionally backups with restic. In the app's flake (README.md, "On a server"):
#
#   nixosModules.shop = import "${platform}/packages/app-kit/nix/module.nix" { inherit self; name = "shop"; title = "Shop"; };
#
# Secrets never go into the Nix store: they live in environmentFile (agenix, sops-nix or a plain root-only
# file). Everything else is plain options, rendered into an environment file the service and the
# `<name>` command share.
{
  self,
  # The service, its user, command, state directory and programs.
  name,
  title ? name,
  # The API's port on loopback; a pilot's is the next.
  port ? 3300,
  # Paths the API answers, besides the platform's.
  apiPaths ? [ ],
}:
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.services.${name};
  inherit (lib)
    mkEnableOption
    mkIf
    mkOption
    optionalString
    types
    ;

  stateDir = "/var/lib/${name}";
  dbPath = "${stateDir}/app.db";
  backupFile = "${stateDir}/backups/app.db";
  filesDir = "${stateDir}/files";
  system = pkgs.stdenv.hostPlatform.system;

  # Fixed by this setup: Caddy on the same host is the one proxy hop, and the api listens on loopback only.
  environment = {
    NODE_ENV = "production";
    HOST = "127.0.0.1";
    API_PORT = toString cfg.port;
    DATABASE_PATH = dbPath;
    FILES_DIR = filesDir;
    WEB_ORIGIN = "https://${cfg.domain}";
    TRUST_PROXY = "1";
    IAM_ROOT_EMAIL = cfg.rootEmail;
    TZ = cfg.timeZone;
    # Nothing is sent without OTEL_EXPORTER_OTLP_ENDPOINT. The app can't name itself: it looks for a package.json
    # where it's started, which is the state directory.
    OTEL_SERVICE_NAME = "${name}";
  }
  // lib.mapAttrs (_: v: if lib.isBool v then lib.boolToString v else toString v) cfg.settings;

  # systemd's EnvironmentFile syntax: double quotes, with backslash and quote escaped.
  quote = v: ''"${lib.replaceStrings [ "\\" "\"" ] [ "\\\\" "\\\"" ] v}"'';
  envFile = pkgs.writeText "${name}.env" (
    lib.concatStrings (lib.mapAttrsToList (k: v: "${k}=${quote v}\n") environment)
  );
  envFiles = lib.optionals (cfg.environmentFile != null) (lib.toList cfg.environmentFile) ++ [
    envFile
  ];
  # The pilot's differences, read last so they win.
  pilotEnvFile = pkgs.writeText "${name}-pilot.env" ''
    API_PORT=${toString cfg.pilot.port}
    BACKGROUND_WORK=off
    OTEL_RESOURCE_ATTRIBUTES=service.namespace=${name}-pilot
  '';

  # Server commands run as the service's user with the service's settings and secrets, in a transient
  # unit: `<name> create-root you@example.cz "Your Name" --company "Company"`, ...
  command = pkgs.writeShellScriptBin "${name}" ''
    set -eu
    if [ "$(id -u)" != 0 ]; then
      echo "${name}: run as root (sudo ${name} ...)" >&2
      exit 1
    fi
    set -- ${cfg.package}/bin/${name}-cli "$@"
    files="${lib.concatMapStringsSep " " (f: "-p EnvironmentFile=${toString f}") envFiles}"
    # A password prompt needs the terminal; scripts pipe their input. Any other stdin (a console that
    # never ends) would keep systemd-run --pipe waiting after the command is done.
    if [ -t 0 ]; then
      io=--pty
    else
      io=--pipe
      [ -p /dev/stdin ] || [ -f /dev/stdin ] || exec </dev/null
    fi
    # shellcheck disable=SC2086
    exec ${config.systemd.package}/bin/systemd-run $io --quiet --wait --collect --service-type=exec \
      -p User=${name} -p Group=${name} -p UMask=0077 -p WorkingDirectory=${stateDir} \
      $files -- "$@"
  '';

  # Restore the newest backup to a temp dir and prove it: the file is there, SQLite's integrity and
  # foreign-key checks pass, and the migrations run clean on the copy (the copy is thrown away).
  restoreTestScript = pkgs.writeShellScriptBin "${name}-restore-test" ''
    set -eu
    tmp=$(mktemp -d)
    trap 'rm -rf "$tmp"' EXIT
    # restic itself with the backup's settings (the service's environment, below): the restic-<name> wrapper
    # NixOS makes is on people's PATH, not on a unit's.
    ${lib.getExe pkgs.restic} --no-cache restore latest --target "$tmp"
    copy="$tmp${backupFile}"
    if [ ! -f "$copy" ]; then
      echo "restore-test: the newest snapshot has no database at ${backupFile}" >&2
      exit 1
    fi
    sqlite3="${pkgs.sqlite}/bin/sqlite3"
    ro="file:$copy?mode=ro"
    if [ "$("$sqlite3" "$ro" 'PRAGMA integrity_check')" != "ok" ]; then
      echo "restore-test: integrity_check failed on the restored database" >&2
      exit 1
    fi
    if [ -n "$("$sqlite3" "$ro" 'PRAGMA foreign_key_check')" ]; then
      echo "restore-test: foreign_key_check found violations in the restored database" >&2
      exit 1
    fi
    users=$("$sqlite3" "$ro" 'SELECT count(*) FROM "user"' 2>/dev/null || echo "?")
    DATABASE_PATH="$copy" ${cfg.package}/bin/${name}-cli migrate </dev/null
    echo "restore-test: newest backup restores clean (integrity ok, migrations clean, $users users)"
  '';

  hardening = {
    NoNewPrivileges = true;
    PrivateTmp = true;
    PrivateDevices = true;
    ProtectSystem = "strict";
    ProtectHome = true;
    ProtectKernelTunables = true;
    ProtectKernelModules = true;
    ProtectKernelLogs = true;
    ProtectControlGroups = true;
    ProtectClock = true;
    ProtectHostname = true;
    ProtectProc = "invisible";
    RestrictAddressFamilies = [
      "AF_INET"
      "AF_INET6"
      "AF_UNIX"
    ];
    RestrictNamespaces = true;
    RestrictRealtime = true;
    RestrictSUIDSGID = true;
    LockPersonality = true;
    SystemCallArchitectures = "native";
    SystemCallFilter = [
      "@system-service"
      "~@privileged"
    ];
    CapabilityBoundingSet = "";
    UMask = "0077";
  };

  apiService =
    { package, environmentFiles }:
    {
      wantedBy = [ "multi-user.target" ];
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];
      # Until root exists the api refuses to start; keep trying instead of giving up after five attempts.
      startLimitIntervalSec = 0;
      serviceConfig = hardening // {
        ExecStart = "${package}/bin/${name}-api";
        EnvironmentFile = environmentFiles;
        User = "${name}";
        Group = "${name}";
        StateDirectory = [
          "${name}"
          "${name}/files"
        ];
        StateDirectoryMode = "0700";
        WorkingDirectory = stateDir;
        Restart = "on-failure";
        RestartSec = "10s";
        # V8 compiles JavaScript to machine code at runtime.
        MemoryDenyWriteExecute = false;
      };
    };

  apiMatcher = "path ${
    lib.concatStringsSep " " (
      [
        "/auth/*"
        "/m/*"
        "/my/*"
        "/vault/*"
        "/p/*"
        "/health"
      ]
      ++ apiPaths
    )
  }";

  # The web app of one package, as static files.
  webSite = package: ''
    root * ${package}/share/${name}/web
    header {
      # The theme script is a file, so scripts need nothing inline. Styles: components set inline
      # styles; data:/blob: for QR codes and downloaded PDFs. Nothing loads from elsewhere, so of the ways to
      # dictate only the server's own speech model works here, not the one that downloads into the browser.
      Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
      X-Content-Type-Options nosniff
      X-Frame-Options DENY
      Referrer-Policy no-referrer
      Cross-Origin-Opener-Policy same-origin
      Permissions-Policy "camera=(), microphone=(self), geolocation=(), payment=()"
    }
    # Hashed file names: cache for good. The pages and the service worker: always check.
    @hashed path /assets/*
    header @hashed Cache-Control "public, max-age=31536000, immutable"
    @pages path / /index.html /book /sw.js /theme.js
    header @pages Cache-Control "no-cache"
    # App routes (/team, /invite/<token>, ...) are the single-page app; a missing asset stays a 404.
    @spa {
      not path /assets/*
      not file
    }
    rewrite @spa /index.html
    file_server
  '';

  # Who gets the pilot: browsers that opened /pilot (a cookie), for as long as there is one. The files are looked
  # for on every request, so starting, promoting or ending a pilot needs no change here and strands nobody.
  # One address for both, so logins, passkeys, notifications and links in emails work the same in either.
  onPilot = ''header_regexp Cookie "(^|; )release=pilot(;|$)"'';
  hasPilotWeb = ''
    file {
      root ${cfg.pilot.package}
      try_files /share/${name}/web/index.html
    }
  '';
  pilotRoutes = ''
    handle /pilot {
      @pilot {
        ${hasPilotWeb}
      }
      header Cache-Control no-store
      header @pilot Set-Cookie "release=pilot; Path=/; Max-Age=7776000; Secure; HttpOnly; SameSite=Lax"
      redir * / 302
    }
    handle /pilot/off {
      header Cache-Control no-store
      header Set-Cookie "release=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax"
      redir * / 302
    }

    # The web app asks which one it is, to say so on the page.
    handle /release.json {
      @pilot {
        ${onPilot}
        ${hasPilotWeb}
      }
      header Cache-Control no-store
      header Content-Type application/json
      respond @pilot `{"release":"pilot"}`
      respond `{"release":"normal"}`
    }

    # Without a server of its own (only the web app differs) the pilot uses the normal one; so do its people while
    # a new pilot's server is still starting, which is before the pilot itself is there.
    @pilotApi {
      ${apiMatcher}
      ${onPilot}
      ${hasPilotWeb}
    }
    handle @pilotApi {
      @ownServer file {
        root ${cfg.pilot.serverPackage}
        try_files /bin/${name}-api
      }
      handle @ownServer {
        reverse_proxy 127.0.0.1:${toString cfg.pilot.port}
      }
      handle {
        reverse_proxy 127.0.0.1:${toString cfg.port}
      }
    }
  '';
  pilotWeb = ''
    @pilotWeb {
      ${onPilot}
      ${hasPilotWeb}
    }
    handle @pilotWeb {
      ${webSite cfg.pilot.package}
    }
  '';
in
{
  options.services.${name} = {
    enable = mkEnableOption "${title}";

    package = mkOption {
      type = types.package;
      default = self.packages.${system}.${name};
      defaultText = lib.literalExpression "${name}.packages.\${system}.${name}";
      description = ''
        The app: server and web app in one package.
      '';
    };

    domain = mkOption {
      type = types.str;
      example = "${name}.example.cz";
      description = "The public name people open; the app's origin is https://<domain>.";
    };

    rootEmail = mkOption {
      type = types.str;
      example = "you@example.cz";
      description = ''
        The root account (IAM_ROOT_EMAIL). Create it before the first start: `sudo ${name} create-root <email> <name> --company "<company>"`.
        The api refuses to start while there are no accounts.
      '';
    };

    port = mkOption {
      type = types.port;
      default = port;
      description = "The api's port on 127.0.0.1 (only Caddy reaches it).";
    };

    pilot = {
      enable = mkEnableOption ''
        a pilot release beside the normal one, on the same database: people who open https://<domain>/pilot get it
        until they open /pilot/off. It sends no email and no reminders (the normal one does, for both)'';
      package = mkOption {
        type = types.package;
        description = ''
          The pilot's build. Meant to be a link that something else points at a build and removes again: while
          nothing is there, everyone gets the normal release.
        '';
      };
      serverPackage = mkOption {
        type = types.package;
        default = cfg.pilot.package;
        defaultText = lib.literalExpression "config.services.${name}.pilot.package";
        description = ''
          The build whose api the pilot runs, also a link. While nothing is there the pilot's web app uses the normal
          api: enough when only the web app changed, and nothing touches the database.
        '';
      };
      port = mkOption {
        type = types.port;
        default = port + 1;
        description = "The pilot api's port on 127.0.0.1.";
      };
    };

    timeZone = mkOption {
      type = types.str;
      default = "Europe/Prague";
      description = "TZ for the api: reminders, calendar feeds and the schedule's days follow it.";
    };

    settings = mkOption {
      type = types.attrsOf (
        types.oneOf [
          types.str
          types.int
          types.bool
        ]
      );
      default = { };
      example = {
        SMTP_HOST = "smtp.example.cz";
        SMTP_PORT = 465;
        SMTP_USER = "info@example.cz";
        MAIL_FROM = "${title} <info@example.cz>";
        VAPID_SUBJECT = "mailto:info@example.cz";
        INVITE_LANGUAGE = "cs";
      };
      description = ''
        More of the server's settings (app-kit's src/config.ts and src/mail.ts list them), as environment variables. Not for
        secrets: these end up in the Nix store. The api refuses to start with unsafe ones and says why.
      '';
    };

    environmentFile = mkOption {
      type = types.nullOr (types.either types.path (types.listOf types.path));
      default = null;
      example = "/run/agenix/${name}-env";
      description = ''
        Secrets as KEY=value lines, readable by root; of several files the last one wins: SESSION_SECRET and MFA_KEY (`openssl rand -hex 32`
        each) and SMTP_PASSWORD. Required in practice: the server refuses to start without the first two.
      '';
    };

    caddy = {
      enable = mkOption {
        type = types.bool;
        default = true;
        description = ''
          A Caddy virtual host for the domain: TLS (Let's Encrypt by default), the web app with its CSP, and
          the api's routes, on one origin. Add `tls`, `import` or more to
          `services.caddy.virtualHosts.<domain>.extraConfig` (or set `useACMEHost`) as needed.
        '';
      };
      serverTimeouts = mkOption {
        type = types.bool;
        default = true;
        description = ''
          Caddy's global `servers` timeouts (10 s for request headers, 2 min idle), so clients can't hold
          connections open by sending slowly. Caddy takes one such block only: turn this off if the host's config
          already has a `servers` block, and in every app on it but one.
        '';
      };
    };

    openFirewall = mkOption {
      type = types.bool;
      default = false;
      description = "Open 80 and 443 (tcp) and 443 (udp, HTTP/3) for Caddy.";
    };

    backup = {
      enable = mkEnableOption "the daily backup: a consistent copy of the database, encrypted by restic";
      repository = mkOption {
        type = types.str;
        example = "s3:https://fsn1.your-objectstorage.com/${name}-backups";
        description = "restic's repository.";
      };
      passwordFile = mkOption {
        type = types.path;
        description = "The repository's encryption password. Lose it and the backups are unreadable.";
      };
      environmentFile = mkOption {
        type = types.nullOr types.path;
        default = null;
        description = "AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY for an S3 repository.";
      };
      timerConfig = mkOption {
        type = types.attrsOf types.str;
        default = {
          OnCalendar = "03:15";
          Persistent = "true";
        };
        description = "When it runs (systemd timer settings).";
      };
      pruneOpts = mkOption {
        type = types.listOf types.str;
        default = [
          "--keep-daily 14"
          "--keep-weekly 8"
          "--keep-monthly 12"
        ];
        description = "Which snapshots restic keeps.";
      };
      restoreTest = mkOption {
        type = types.bool;
        default = true;
        description = ''
          Nightly restore check (${name}-restore-test): restore the newest restic snapshot to a temp dir,
          integrity-check the database and run the migrations on the copy. A backup nobody has restored is a
          hope, not a backup; failures land in the journal under service ${name}-restore-test.
        '';
      };
    };
  };

  config = mkIf cfg.enable {
    users.users.${name} = {
      isSystemUser = true;
      group = "${name}";
      home = stateDir;
    };
    users.groups.${name} = { };

    environment.systemPackages = [ command ];

    systemd.services.${name} =
      apiService {
        inherit (cfg) package;
        environmentFiles = envFiles;
      }
      // {
        description = "${title}";
      };

    systemd.services."${name}-pilot" = mkIf cfg.pilot.enable (
      lib.recursiveUpdate
        (apiService {
          package = cfg.pilot.serverPackage;
          environmentFiles = envFiles ++ [ pilotEnvFile ];
        })
        {
          description = "${title}, the pilot release";
          after = [
            "network-online.target"
            "${name}.service"
          ];
          unitConfig.ConditionPathExists = "${cfg.pilot.serverPackage}/bin/${name}-api";
        }
    );

    services.restic.backups.${name} = mkIf cfg.backup.enable {
      inherit (cfg.backup) repository timerConfig pruneOpts;
      # Strings, so a path given here isn't copied into the Nix store.
      passwordFile = toString cfg.backup.passwordFile;
      environmentFile =
        if cfg.backup.environmentFile == null then null else toString cfg.backup.environmentFile;
      initialize = true;
      # The files people uploaded are only ever added or removed, never changed: as they are.
      paths = [
        backupFile
        filesDir
      ];
      # SQLite's online backup, checked, while the app keeps running.
      backupPrepareCommand = "${lib.getExe command} backup ${backupFile} </dev/null";
      extraBackupArgs = [
        "--host"
        "${name}"
        "--tag"
        "daily"
      ];
      runCheck = true;
    };

    # The restore check runs as root: the restic wrapper reads the root-only password and environment
    # files. It only reads the backup bucket and writes to its private /tmp.
    systemd.services."${name}-restore-test" = mkIf (cfg.backup.enable && cfg.backup.restoreTest) {
      description = "${title} backup restore check (newest restic snapshot)";
      environment = {
        RESTIC_REPOSITORY = cfg.backup.repository;
        RESTIC_PASSWORD_FILE = toString cfg.backup.passwordFile;
      };
      serviceConfig = {
        Type = "oneshot";
        ExecStart = "${restoreTestScript}/bin/${name}-restore-test";
        PrivateTmp = true;
        UMask = "0077";
      }
      // lib.optionalAttrs (cfg.backup.environmentFile != null) {
        EnvironmentFile = toString cfg.backup.environmentFile;
      };
    };

    systemd.timers."${name}-restore-test" = mkIf (cfg.backup.enable && cfg.backup.restoreTest) {
      wantedBy = [ "timers.target" ];
      timerConfig = {
        OnCalendar = "04:15";
        Persistent = true;
        Unit = "${name}-restore-test.service";
      };
    };

    services.caddy = mkIf cfg.caddy.enable {
      enable = true;
      globalConfig = optionalString cfg.caddy.serverTimeouts ''
        servers {
          timeouts {
            read_header 10s
            idle 2m
          }
        }
      '';
      # No access log: URLs carry calendar-feed and booking-status tokens, and the api already logs
      # every request with them masked (redactUrl).
      virtualHosts.${cfg.domain} = {
        logFormat = "output discard";
        extraConfig = ''
          encode zstd gzip

          header {
            Strict-Transport-Security "max-age=31536000"
            -Server
          }

          # The api sets its own headers (deny-all CSP, nosniff, no referrer, no framing). Caddy replaces
          # X-Forwarded-For with the client's address, so the api trusts one hop (TRUST_PROXY=1).
          route {
            ${optionalString cfg.pilot.enable pilotRoutes}
            @api ${apiMatcher}
            handle @api {
              reverse_proxy 127.0.0.1:${toString cfg.port}
            }
            ${optionalString cfg.pilot.enable pilotWeb}
            handle {
              ${webSite cfg.package}
            }
          }
        '';
      };
    };

    networking.firewall = mkIf cfg.openFirewall {
      allowedTCPPorts = [
        80
        443
      ];
      allowedUDPPorts = [ 443 ];
    };
  };
}
