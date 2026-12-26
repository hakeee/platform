# An app: the server (Node, self-contained: src/build.ts) and the built web app.
#   $out/lib/<name>         the server, its migrations and npm packages
#   $out/share/<name>/web   the static web app (Caddy serves it)
#   $out/bin/<name>-api     the server; $out/bin/<name>-cli <command> its commands (src/commands.ts)
# The app is in app/ of its repo (vite build → app/dist, app/dist-server), with the platform linked from ../platform.
{
  lib,
  stdenv,
  nodejs_24,
  pnpm_11,
  fetchPnpmDeps,
  pnpmConfigHook,
  makeWrapper,
  removeReferencesTo,
  name,
  description,
  # The app's package in its pnpm workspace.
  filter ? "@${name}/app",
  version,
  src,
  # platform.nix's result.
  platform,
  # Of the npm packages. After a change to the app's pnpm-lock.yaml: set lib.fakeHash, build, and copy the hash Nix reports.
  hash,
}:

stdenv.mkDerivation (finalAttrs: {
  pname = name;
  inherit version src;

  nativeBuildInputs = [
    nodejs_24
    pnpm_11
    pnpmConfigHook
    makeWrapper
    removeReferencesTo
  ];

  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs) pname version src;
    pnpm = pnpm_11;
    fetcherVersion = 5;
    inherit hash;
  };

  # Next to this repo, where pnpm-workspace.yaml's links point.
  postUnpack = "ln -s ${platform} platform";

  buildPhase = ''
    runHook preBuild
    pnpm --filter ${filter} run build
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    mkdir -p $out/lib $out/share/${name}
    cp -r app/dist-server $out/lib/${name}
    cp -r app/dist $out/share/${name}/web

    # Source maps and comments name the platform's files by their store path, which would bring its whole tree along.
    find $out/lib/${name} -maxdepth 1 -type f -exec remove-references-to -t ${platform} {} +

    # Telemetry first; it does nothing unless OTEL_EXPORTER_OTLP_ENDPOINT is set.
    makeWrapper ${lib.getExe nodejs_24} $out/bin/${name}-api \
      --set-default NODE_ENV production \
      --set-default APP_VERSION ${version} \
      --add-flags --enable-source-maps \
      --add-flags --import \
      --add-flags $out/lib/${name}/register.js \
      --add-flags $out/lib/${name}/main.js
    makeWrapper ${lib.getExe nodejs_24} $out/bin/${name}-cli \
      --set-default NODE_ENV production \
      --add-flags --enable-source-maps \
      --add-flags $out/lib/${name}/cli.js
    runHook postInstall
  '';

  # As systemd starts them, from a folder of their own. Without its settings the server refuses to start, which is as
  # far as it can get here; `migrate` needs none, and goes through every module.
  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    (cd "$(mktemp -d)" && DATABASE_PATH=$PWD/app.db OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:9 \
      timeout 60 $out/bin/${name}-api 2>&1 || true) | tee start.log
    grep -q "refusing to start in production" start.log
    (cd "$(mktemp -d)" && DATABASE_PATH=$PWD/app.db $out/bin/${name}-cli migrate)
    runHook postInstallCheck
  '';

  disallowedReferences = [ platform ];

  meta = {
    inherit description;
    mainProgram = "${name}-api";
    platforms = lib.platforms.linux;
  };
})
