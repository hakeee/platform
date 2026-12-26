# The platform's checkout as the app's build finds it at ../platform: its sources, its npm packages, and `ui` built (the
# one package that is only used built).
{
  stdenv,
  nodejs_24,
  pnpm_11,
  fetchPnpmDeps,
  pnpmConfigHook,
  src,
  # Of the npm packages. After a change to the platform's pnpm-lock.yaml: set lib.fakeHash, build, and copy the hash Nix reports.
  hash,
}:

stdenv.mkDerivation (finalAttrs: {
  pname = "hakeee-platform-tree";
  version = "0";
  inherit src;

  nativeBuildInputs = [
    nodejs_24
    pnpm_11
    pnpmConfigHook
  ];

  # The root holds the shared single copies (drizzle, zod, fastify, react, better-sqlite3).
  pnpmWorkspaces = [
    "."
    "./libs/*"
    "./modules/*"
    "./packages/app-kit"
    "./packages/module-host"
    "./packages/vault-service"
    "./packages/vault-service-react"
    "./packages/ui"
  ];
  pnpmDeps = fetchPnpmDeps {
    inherit (finalAttrs)
      pname
      version
      src
      pnpmWorkspaces
      ;
    pnpm = pnpm_11;
    fetcherVersion = 5;
    inherit hash;
  };

  buildPhase = ''
    runHook preBuild
    (cd packages/ui && pnpm exec vite build)
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall
    cp -r . $out
    runHook postInstall
  '';
  # Nothing here is run or linked from the result: it's read by the app's build.
  dontFixup = true;
})
