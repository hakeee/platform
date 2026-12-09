{ pkgs ? import <nixpkgs> {} }:

let
  # llama.cpp needs 0.8.0 (b11960) or newer for LFM3-Audio; the system
  # channel ships b9190, so take it from a pinned nixos-unstable.
  unstable = import (builtins.fetchTarball {
    url = "https://github.com/NixOS/nixpkgs/archive/e713fda5ec9fad59317d86214b1ee646a11896ea.tar.gz";
    sha256 = "sha256-OKvZpNQnLc24N/vuklyiHDYmFT4ZQRb5b3Rovh1/Hkg=";
  }) {};
in
pkgs.mkShell {
  buildInputs = [
    pkgs.nodejs_24
    pkgs.pnpm
    # Speech: `llama serve` hosts LFM3-Audio, `pw-record` captures the mic.
    # CPU build; the 2B Q4_K_M model transcribes faster than real time on it.
    unstable.llama-cpp
    pkgs.pipewire
  ];

  # Some terminals (e.g. IDE-embedded ones) start without XDG_RUNTIME_DIR,
  # and pw-record then fails with "pw_context_connect() failed: Host is down"
  # because it can't find the PipeWire socket.
  shellHook = ''
    export XDG_RUNTIME_DIR="''${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"
  '';
}
