# @hakeee/ai

providers (Ollama, OpenAI-compatible, fake) and embedders for search by meaning (the same three) and an assistant: consent for cloud, timeouts, redaction, usage events; `limitProvider` for a local server with one slot (colibri): one request at a time, the rest wait in order; `traceProvider` makes every model call a `chat <model>` span (GenAI conventions: model, tokens, timings, never text), applied by the ai module; transcribers for speech to text (`openAiCompatibleTranscriber`: `/v1/audio/transcriptions`, e.g. `llama serve` with LFM3-Omni; `wavOf`)

(Moved here from the platform's AGENTS.md, which keeps a one-line index and the rules every package follows.)
