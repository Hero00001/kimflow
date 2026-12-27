<!--
  Release notes for the NEXT release.

  Write them here, commit them, then run:
    Actions -> Release (Windows) -> Run workflow

  {{version}} is replaced with the number you type (e.g. 1.4.2). Use it in the
  heading so the notes can never disagree with the release.

  After the release is published, replace this file with notes for the next one.
  Older notes live on GitHub with each release and in this file's git history.
-->

# KimFlow {{version}}

A maintenance release. Deepgram moved to its new SDK, and the build toolchain
caught up with the current major versions. Nothing in the UI moved.

## Deepgram

- KimFlow now talks to Deepgram through SDK v5. The old client calls no longer
  exist, so this was required, not cosmetic.
- Long dictations are no longer cut off by the client. The request ceiling went
  from 60 seconds to 300 seconds; the 10 minute recording cap is unchanged.
- Cancel now aborts the Deepgram request instead of letting it finish in the
  background and ignoring the reply.
- A failed Deepgram request shows one readable line in Settings. Proxy HTML
  error pages are trimmed down to the useful text instead of dumping status
  and markup into the dialog.

## Under the hood

- Electron 45.6, Vite 8, TypeScript 7, electron-builder 26, concurrently 10,
  wait-on 9, axios 1.22, form-data 4.0.7, @deepgram/sdk 5.21.
- The test loader now transpiles with esbuild, because TypeScript 7 dropped
  its single-file transpile API. esbuild is a dev dependency and does not
  ship in the installer.
- ws updated to 8.23.4. One dev-only advisory remains in tar, which sits
  inside electron-builder's packaging tools and never runs in the app.
- README rewritten: shorter, with diagrams for the dictation pipeline and the
  two windows.

## Known limitations

- No auto-update and no code signing, unchanged from earlier releases.
