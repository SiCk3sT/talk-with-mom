# Talk with Mom

A face-to-face conversation app for a deaf ASL signer, made to run in a phone's browser (iPhone or Android) and be added to the home screen.

- **Her signs become spoken English.** The camera tracks only her hands (MediaPipe Hand Landmarker, on the phone). She teaches the app her own signs, a few examples each, and it reads them one at a time and speaks the words aloud. No face or body points are used, and no picture is saved or sent.
- **Speech is shown to her in sign.** The phone's speech recognition captions what people say. Words that have a recorded sign clip play as video, one after another, with the captions underneath.
- **Her voice.** She reads everyday phrases aloud (Her voice tab). The recordings stay on the phone until saved as one file, which is used to fine-tune a speech model on her voice so the other person gets clear English.
- **Everything stays on the phone.** Signs and clips live in the browser's storage. Use Signs → Save backup to keep a copy.

## Files

- `index.html`, `style.css`, `app.js`: the app.
- `voice.js`, `phrases.js`: recording her voice for a personal speech model.
- `signs.js`: hand features, cutting signs at pauses, and matching against her examples (dynamic time warping). No browser APIs, so it is tested in Node.
- `models/hand_landmarker.task`: Google's MediaPipe hand model (Apache 2.0).
- `sw.js`, `manifest.webmanifest`, icons: home-screen install and offline use.

## Test

```
node test/signs.test.mjs
```

## Limits

- It knows only the signs she taught it, read one at a time with a short pause between them. It does not follow fast, flowing signing.
- How well speech recognition works depends on the phone's browser (Safari on iPhone uses Apple's dictation).
