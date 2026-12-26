# vaulter-slides

Full-stack Vaulter Office Presentations module (`vaulter/slides`): Laravel 13 / Packman backend package, PostgreSQL 18 schema & projections, browser-safe TypeScript presentation runtime + bounded OOXML PPTX engine, and Vue 3 presenter/audience viewer.

## Packages & Contracts

- `packages/slides/` (`axiomasoft/vaulter-slides`) — Laravel/Packman module (`VaulterSlidesServiceProvider`, `SlidesModule`, `PresentationDocumentType`, `SlidesFileHandler`, `SlidesRouteLabelSource`, `SlidesSchema`, authenticated `/api/vaulter-slides/v1/*` API, `vaulter-slides:recover`).
- `packages/runtime/` (`@vaulter/slides-runtime`) — browser-safe DOM-free presentation model, recursive `GroupShape` operations with structural sharing & idempotent retry deduplication, strict presenter/audience projection & render tree, and bounded OOXML `.pptx` parser/serializer (`fflate`, ZIP-bomb/path-traversal/XXE/prototype-pollution guards).
- `packages/vue/` (`@vaulter/slides-vue`) — Vue 3 `SlidesViewer` component (absolute/rotated layers, slide backgrounds, rich text runs, O(1) `rowspan`/`colspan` tables, recursive group rendering, speaker notes editor, presenter slide toolbar, keyboard navigation, fullscreen mode, `./style.css`) and typed HTTP client (`createSlidesClient`, `SlidesApiError`).
- `contracts/host/v1/module.json` — strict `@vaulter/host` module manifest (`vaulter/slides`).
- `contracts/v1/capabilities.json` — extended operational capabilities, limits, and isolation invariants.
- `contracts/http-v1.yaml` — OpenAPI 3.1 HTTP API contract.

## Security & Reliability Guarantees

- **Strict audience isolation**: audience API reads, projections, and render trees strip speaker notes, hidden slides, `sourceIndex`, animations, `unsupported_animation` warnings, and deck/slide `unsupportedParts` before serialization/IPC.
- **Optimistic concurrency & idempotency**: mutations require strong ETag `If-Match` / `X-Vaulter-If-Match` (`428`/`412`), execute atomically inside `AtomicDocumentMutation::run()`, and enforce SHA-256 payload-digest idempotency (`409 idempotency_payload_mismatch`).
- **Authorization & error envelope**: real Vaulter Drive ACL checks (`View`, `Edit`, `Download`) with post-read re-verification, `404` masking, `413` body limits, and RFC 9457 `application/problem+json` with `Cache-Control: private, no-store`.
- **Database integrity**: `v_slides_commands`, `v_slides_projections`, and `v_slides_exchange_jobs` are tenant-scoped with covering indexes on every foreign key (verified against PostgreSQL 18.7 via `scripts/ci/unindexed-fks.sql`).

## Local Verification

```bash
# PHP quality & tests (SQLite + PostgreSQL 18.7)
composer validate --no-check-publish --no-check-version --strict
composer lint:check
composer analyse
composer refactor:check
composer test
composer test:types

# Engineering stop-cranes
python3 scripts/ci/engineering-rails.py --root .
python3 scripts/ci/engineering-rails.py --self-test

# TypeScript / Vue workspaces
npm ci
npm run build
npm run typecheck
npm test
npm run test:contract
```
