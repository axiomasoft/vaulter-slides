import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const manifest = JSON.parse(readFileSync(resolve(root, 'contracts/host/v1/module.json'), 'utf8'))
const capabilities = JSON.parse(readFileSync(resolve(root, 'contracts/v1/capabilities.json'), 'utf8'))
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))

// 1. Strict @vaulter/host validateModuleManifest rules (exact allowed key set).
const ALLOWED_MANIFEST_KEYS = new Set([
  'id',
  'version',
  'hostProtocolMajor',
  'dependencies',
  'handlers',
  'capabilities',
  'title',
])
const FORBIDDEN_CODE_KEYS = new Set([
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
])
const MODULE_ID_RE = /^[a-z0-9][a-z0-9._/-]*$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const FORBIDDEN_URL_RE = /^\s*(?:https?:|data:|javascript:|blob:|vbscript:)/i

for (const key of Object.keys(manifest)) {
  assert.equal(FORBIDDEN_CODE_KEYS.has(key), false, `Forbidden key "${key}" present in manifest`)
  assert.equal(ALLOWED_MANIFEST_KEYS.has(key), true, `Unknown manifest top-level key "${key}"`)
}
assert.match(manifest.id, MODULE_ID_RE)
assert.equal(manifest.id, 'vaulter/slides')
assert.match(manifest.version, SEMVER_RE)
assert.equal(manifest.version, pkg.version)
assert.equal(manifest.hostProtocolMajor, 1)
assert.ok(Array.isArray(manifest.dependencies) && manifest.dependencies.length > 0)
for (const dep of manifest.dependencies) {
  assert.match(dep.id, MODULE_ID_RE)
  for (const k of Object.keys(dep)) {
    assert.ok(k === 'id' || k === 'optional', `Unknown dependency key "${k}"`)
  }
}
assert.deepEqual(manifest.handlers, ['vaulter/slides'])
assert.ok(
  Array.isArray(manifest.capabilities)
  && manifest.capabilities.length > 0
  && manifest.capabilities.every((c) => typeof c === 'string' && c.length > 0),
)
assert.equal(typeof manifest.title, 'string')
assert.equal(FORBIDDEN_URL_RE.test(JSON.stringify(manifest)), false)

// Also verify against sibling vaulter/packages/host/src/manifest.ts when present!
const siblingManifestPath = resolve(root, '../vaulter/packages/host/src/manifest.ts')
if (existsSync(siblingManifestPath)) {
  const { validateModuleManifest } = await import(siblingManifestPath)
  const validation = validateModuleManifest(manifest)
  assert.equal(
    validation.valid,
    true,
    `@vaulter/host validateModuleManifest failed: ${JSON.stringify(validation.errors)}`,
  )
}

// 2. Verify extended capabilities contract.
assert.equal(capabilities.schema, 'vaulter.slides.capabilities/v1')
assert.equal(capabilities.viewerKey, 'vaulter/slides')
assert.deepEqual(capabilities.extensions, ['pptx', 'ppt'])
assert.equal(capabilities.isolation.allowDomInRuntime, false)
assert.equal(capabilities.isolation.allowNodeBuiltinsInBrowserRuntime, false)
assert.equal(capabilities.isolation.audienceReceivesNotes, false)
assert.equal(capabilities.isolation.audienceReceivesHiddenSlides, false)
assert.equal(capabilities.isolation.audienceReceivesSourceIndex, false)
assert.equal(capabilities.isolation.audienceReceivesAnimations, false)
assert.equal(capabilities.isolation.audienceReceivesUnsupportedParts, false)

// 3. Runtime source modules must remain strictly DOM/Vue/IPC/Node-builtin free (browser-safe).
for (const rel of [
  'packages/runtime/src/slide.ts',
  'packages/runtime/src/renderTree.ts',
  'packages/runtime/src/operations.ts',
  'packages/runtime/src/pptx.ts',
  'packages/runtime/src/index.ts',
]) {
  const src = readFileSync(resolve(root, rel), 'utf8')
  for (const forbidden of [
    /\bdocument\b/,
    /\bwindow\b/,
    /\bHTMLElement\b/,
    /from\s+['"]vue['"]/,
    /from\s+['"]@tauri-apps\//,
    /from\s+['"]node:/,
    /\bBuffer\b/,
    /\bfetch\s*\(/,
  ]) {
    assert.equal(
      forbidden.test(src),
      false,
      `Forbidden dependency pattern ${forbidden} found in ${rel}`,
    )
  }
}

// 4. Import built runtime and vue ESM bundles and verify public exports & CSS artifact.
const runtimeDist = resolve(root, 'packages/runtime/dist/index.js')
const vueDist = resolve(root, 'packages/vue/dist/vaulter-slides-vue.js')
const vueCss = resolve(root, 'packages/vue/dist/vaulter-slides-vue.css')
assert.equal(existsSync(runtimeDist), true, 'Missing built runtime bundle packages/runtime/dist/index.js (run npm run build first)')
assert.equal(existsSync(vueDist), true, 'Missing built Vue bundle packages/vue/dist/vaulter-slides-vue.js (run npm run build first)')
assert.equal(existsSync(vueCss), true, 'Missing built Vue stylesheet packages/vue/dist/vaulter-slides-vue.css')

const runtimeExports = await import(runtimeDist)
for (const name of capabilities.publicExports.runtime) {
  assert.ok(name in runtimeExports, `Missing built runtime export "${name}"`)
}

const vueExports = await import(vueDist)
for (const name of capabilities.publicExports.vue) {
  assert.ok(name in vueExports, `Missing built Vue export "${name}"`)
}
assert.equal(vueExports.SLIDES_VIEWER_KEY, 'vaulter/slides')

console.log(`host-contract: OK (${manifest.id} v${manifest.version})`)
