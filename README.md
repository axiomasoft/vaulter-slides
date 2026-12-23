# vaulter-slides

DOM-free presentation model, render tree, audience/presenter projection, reversible operations, and Vue 3 viewer for PPTX (`EX01`).

## Structure

- `contracts/host/v1/module.json` — declarative host module manifest (`vaulter/slides`, `contractMajor: 1`).
- `packages/runtime/src/slide.ts` — pure presentation model (`Deck`, `Slide`, `Shape`, separate `ViewState` / selection / viewport, `validateDeck`).
- `packages/runtime/src/renderTree.ts` — DOM-free `deck → slides → render tree` builder, `projectDeckForRole` (strips speaker notes and hidden slides for audience before IPC), `assertNoAudienceLeak`, `exportStaticCopy`.
- `packages/runtime/src/operations.ts` — reversible `SlideOperation` envelopes with optimistic `expectedRevision`, `undoOperation`, revision checkpoints, and `convertLegacyPptToCopy`.
- `packages/vue/src/Viewer.vue` — isolated Vue 3 viewer component supporting presenter/audience views, warnings, static copy export, and download-original fallback when disabled.
- `tests/render.test.ts` — Node native test suite (`node --test`).
- `tests/consumer/host-contract.mjs` — host manifest and runtime boundary contract check.

## Guarantees

- `slideId` and `shapeId` are independent from array indices, selection state, and viewport position.
- Audience projection removes speaker notes, animations, and hidden slides before crossing any IPC or serialization boundary.
- Missing fonts emit `font_substituted` warnings; unsupported animations emit `unsupported_animation` warnings; unsupported OOXML parts remain preserved verbatim in source.
- Disabling the extension keeps the original file available via `download-original`.
- Legacy `.ppt` conversion and static exports always produce separate copied objects without mutating the source.
- Single-author reversible commands require matching `expectedRevision`; multi-author realtime (`CO03`) is explicitly disabled in v0.1.

## Checks

```bash
npm ci
npm test -- tests/render.test.ts
npm run test:contract
```

> Uses Node.js built-in test runner (`node --test`) and native TypeScript type-stripping (Node >= 22.6). Vue SFC typechecking (`vue-tsc`) and Vitest are optional consumer/CI tooling.
