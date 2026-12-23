import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const manifest = JSON.parse(readFileSync(resolve(root, 'contracts/host/v1/module.json'), 'utf8'))
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
const vueIndex = readFileSync(resolve(root, 'packages/vue/src/index.ts'), 'utf8')

// 1. Identity and versioning.
assert.equal(manifest.schemaVersion, '1.0.0')
assert.equal(manifest.id, 'vaulter/slides')
assert.equal(manifest.name, pkg.name)
assert.equal(manifest.version, pkg.version)
assert.equal(manifest.contractMajor, 1)
assert.equal(manifest.viewerKey, 'vaulter/slides')
assert.ok(vueIndex.includes("SLIDES_VIEWER_KEY = 'vaulter/slides'"))

// 2. Format declaration and safe fallback when disabled.
assert.deepEqual(manifest.extensions, ['pptx'])
assert.deepEqual(manifest.mime, [
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
])
assert.equal(manifest.signatureProbe, 'zip-ooxml-pptx')
assert.equal(manifest.fallbackAction, 'download-original')
assert.deepEqual(manifest.modes, ['view', 'present'])

// 3. Minimal ports and explicit command gating.
assert.deepEqual(manifest.requiredPorts, [
  'session.describe',
  'resources.open',
  'bytes.read',
  'bytes.close',
])
assert.ok(Array.isArray(manifest.optionalPorts))
assert.ok(Array.isArray(manifest.requires))
assert.equal(manifest.requires.length, 0)
assert.ok(Array.isArray(manifest.commands))
assert.ok(manifest.commands.length >= 1)

// 4. Forbidden executable keys must never appear in a host manifest.
const forbiddenKeys = [
  'script',
  'code',
  'eval',
  'moduleUrl',
  'remoteEntry',
  'cdnUrl',
  'importUrl',
  'loaderUrl',
  'function',
  'html',
]
for (const key of forbiddenKeys) {
  assert.equal(Object.hasOwn(manifest, key), false, `Forbidden key "${key}" present in manifest`)
}

// 5. Isolation guarantees.
assert.equal(manifest.isolation.allowDomInRuntime, false)
assert.equal(manifest.isolation.audienceReceivesNotes, false)
assert.equal(manifest.isolation.audienceReceivesHiddenSlides, false)
assert.equal(manifest.isolation.disableFallback, 'download-original')
assert.equal(manifest.capabilities.audienceProjectionStripsNotesAndHidden, true)
assert.equal(manifest.capabilities.preserveUnsupportedInSource, true)
assert.equal(manifest.capabilities.multiAuthorRealtime, false)

// 6. Runtime modules must remain strictly DOM/Vue/IPC free.
for (const rel of [
  'packages/runtime/src/slide.ts',
  'packages/runtime/src/renderTree.ts',
  'packages/runtime/src/operations.ts',
  'packages/runtime/src/index.ts',
]) {
  const src = readFileSync(resolve(root, rel), 'utf8')
  for (const forbidden of [
    /\bdocument\b/,
    /\bwindow\b/,
    /\bHTMLElement\b/,
    /from\s+['"]vue['"]/,
    /from\s+['"]@tauri-apps\//,
    /\bfetch\s*\(/,
  ]) {
    assert.equal(
      forbidden.test(src),
      false,
      `Forbidden dependency pattern ${forbidden} found in ${rel}`,
    )
  }
}

console.log(`host-contract: OK (${manifest.id} v${manifest.version})`)
