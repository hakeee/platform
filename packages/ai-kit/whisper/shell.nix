# The Whisper speech server (`server.py`): faster-whisper on the CPU, with the OpenAI transcription endpoint.
#   nix-shell whisper/shell.nix --run "python3 whisper/server.py"     (or `pnpm whisper`)
{ pkgs ? import <nixpkgs> {} }:
pkgs.mkShell {
  buildInputs = [
    (pkgs.python3.withPackages (p: [ p.faster-whisper p.fastapi p.uvicorn p.python-multipart ]))
  ];
}
