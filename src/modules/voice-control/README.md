# voice-control

Spoken commands, recognised on the phone. `grammar.ts` lists every phrase. After changing its words, run `node src/modules/voice-control/make-tokens.mjs`.

- `assets/encoder.onnx`, `assets/decoder.onnx`: Moonshine tiny, English, quantized, from npm `@moonshine-ai/moonshine-js` 0.1.29. MIT, Copyright Moonshine AI.
- `assets/speech.onnx`: Silero VAD v5, from npm `@ricky0123/vad-web` 0.0.31. MIT, Copyright Silero Team.

- `assets/pieces.txt`: the model's word pieces, written by `make-tokens.mjs`, to show what was heard.

They load only when a player turns voice control on.
