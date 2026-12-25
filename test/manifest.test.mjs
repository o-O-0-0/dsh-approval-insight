import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

test('package files include the declared bundle patch and runtime entry points', () => {
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.ok(pkg.files.includes('cordis.patch.yml'), 'files must include cordis.patch.yml')
  for (const entry of ['index.js', 'client.js', 'lib', 'locale/*.json', 'icon.svg', 'LICENSE']) {
    assert.ok(pkg.files.includes(entry), 'files must include ' + entry)
  }
})

test('package manifest targets the running DSH line and has no runtime dependencies', () => {
  assert.equal(pkg.name, 'dsh-approval-insight')
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.engines.dsh, '^0.3.0-rc.5')
  assert.equal(pkg.dependencies, undefined)
})
