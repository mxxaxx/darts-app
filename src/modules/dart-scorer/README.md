# dart-scorer

Camera dart scoring for iPhone Safari. Everything runs on the phone, in a Web Worker.

    import { createDartScorer } from './modules/dart-scorer/index.ts';
    const s = createDartScorer(videoElement);
    s.on('dart', (d) => {});           // { segment: 1-20 | 25, multiplier: 0-3 (0 = miss), confidence: 0-1, x, y }
    s.on('dartsRemoved', () => {});
    s.on('boardStatus', (v) => {});    // 'searching' | 'locked' | 'lost'
    s.on('lighting', (v) => {});       // { ok, reason? }
    s.on('framing', (v) => {});        // { ok, hint? }
    s.on('count', (v) => {});          // { seen, sure }: darts in the board now, a hint only; `sure` is the chance that it is right
    s.on('speed', (v) => {});          // { frame, network, model }: ms, and 'large' or 'small' network
    await s.start();                   // rejects if the browser cannot run it
    s.setIdle(true);                  // while somebody else throws: looks about 7 times less often
    s.expectMore();                   // the player removed a false dart, so one more can come
    s.heard(clear);                   // a dart was heard landing: look harder for it. clear = little doubt about the sound
    s.on('unseen', () => {});         // a clear one was heard, but no dart showed up: it may have missed the board
    s.resetTurn();                     // when the player's own turn begins

`x` and `y` are the landing point in millimetres from the bull (x right, y down), for drawing the dart.

## How it works
1. `boardFinder.ts` finds the board in any frame (wires meet at the bull, ring colours, then an exact fit on every wire). It measures this board's own ring widths and follows the board when the phone moves.
2. `tipNet.ts` flattens the picture to a straight-on view and compares the board before and after a throw with a small network (`assets/dart-tips.onnx`, 8.1 MB). A phone that needs more than 300 ms for one run gets `dart-tips-small.onnx` instead (3.6 MB, about half the work).
3. `boardMesh.ts` lines every picture up, and `vote.ts` adds up three opinions: that network, a second one that looks at a single picture and also counts the darts, up to three (`dart-count.onnx`, 3.9 MB), and `irregular.ts`, plain vision without a network.
4. `scorer.ts` decides when the picture is settled, which darts are new, and when the darts were pulled.

5. When the phone moved while a dart may have landed, the change is still judged, with a higher bar and only once the phone rests. Past 14 mm of slide nothing can be told apart, so it starts over from the new picture.
6. `hit.ts` (fed by voice control, which owns the microphone) hears a dart land. It never scores: it keeps the scorer looking for 12 looks and makes the first 6 a little easier.

## Setup
Needs `npm i onnxruntime-web@1.31.1` (MIT). Vite bundles the worker, the model and the wasm file by itself; nothing to serve separately.

## Licences
- `dart-tips.onnx`, `dart-tips-small.onnx` and `dart-count.onnx` were trained for this app on the DeepDarts dataset by McNally, Walters, Vats, Wong and McPhee, licensed CC BY 4.0 (https://ieee-dataport.org/open-access/deepdarts-dataset).
- All three were also trained on these Roboflow Universe projects, all CC BY 4.0, with the pictures flattened, recoloured and combined: dartpg/autodarts_only_tip, darts-yolo/dart_final, darts-yolo/static_tip, jonas-workspace-lm7ia/dart-pose-v6. The rest of the pictures are drawn 3D boards of our own.
- Paid use is allowed with credit, so the app must name all of them where it shows its credits.
- onnxruntime-web: MIT.
