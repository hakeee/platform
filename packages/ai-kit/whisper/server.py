"""
Speech to text on the host: faster-whisper (Whisper large-v3-turbo by default) behind the OpenAI endpoint
`POST /v1/audio/transcriptions` (multipart: `file`, `model`, `language`, `prompt`), which libs/ai's
`openAiCompatibleTranscriber` and the ai module's dictation speak.

- Nothing touches disk but the model itself: each upload is decoded from memory, and nothing is kept or logged
  (no audio, no text).
- One transcription at a time (the CPU is shared with the rest of the host); others wait their turn.
- Silence is cut first (faster-whisper's VAD), so Whisper doesn't invent a sentence for a quiet clip.
- Listens on 127.0.0.1 only.

Settings (environment): WHISPER_PORT (9932), WHISPER_MODEL (mobiuslabsgmbh/faster-whisper-large-v3-turbo),
WHISPER_DEVICE (cpu), WHISPER_COMPUTE (int8), WHISPER_THREADS (8), WHISPER_BEAM (1).
"""

import io
import os
import threading
import time

import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from faster_whisper import WhisperModel

MODEL = os.environ.get("WHISPER_MODEL", "mobiuslabsgmbh/faster-whisper-large-v3-turbo")
model = WhisperModel(
    MODEL,
    device=os.environ.get("WHISPER_DEVICE", "cpu"),
    compute_type=os.environ.get("WHISPER_COMPUTE", "int8"),
    cpu_threads=int(os.environ.get("WHISPER_THREADS", "8")),
)
# Greedy decoding (1) is several times faster than a beam search on a busy CPU, and as good for dictation.
BEAM = int(os.environ.get("WHISPER_BEAM", "1"))
one_at_a_time = threading.Lock()
app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
# A clip longer than this isn't dictation (25 MB is OpenAI's own limit).
MAX_BYTES = 25 * 1024 * 1024


@app.get("/health")
def health():
    return {"status": "ok", "model": MODEL}


@app.get("/v1/models")
def models():
    return {"object": "list", "data": [{"id": MODEL, "object": "model", "owned_by": "whisper"}]}


@app.post("/v1/audio/transcriptions")
def transcribe(
    file: UploadFile = File(...),
    model_name: str = Form("", alias="model"),
    language: str = Form(""),
    prompt: str = Form(""),
):
    audio = file.file.read(MAX_BYTES + 1)
    if len(audio) > MAX_BYTES:
        raise HTTPException(413, "audio too long")
    started = time.monotonic()
    with one_at_a_time:
        segments, info = model.transcribe(
            io.BytesIO(audio),
            language=language or None,
            initial_prompt=prompt or None,
            beam_size=BEAM,
            vad_filter=True,
            condition_on_previous_text=False,
        )
        text = " ".join(s.text.strip() for s in segments).strip()
    return {
        "text": text,
        "language": info.language,
        "duration": round(info.duration, 2),
        "processing": round(time.monotonic() - started, 2),
    }


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("WHISPER_PORT", "9932")), log_level="warning", access_log=False)
