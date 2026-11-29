import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('manifest has only Stremio Web, paired loopback, and user-granted subtitle hosts', async () => {
  const manifest = JSON.parse(await readFile(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.host_permissions, ['https://web.stremio.com/*', 'http://127.0.0.1:3210/*']);
  assert.deepEqual(manifest.optional_host_permissions, ['http://*/*', 'https://*/*']);
  assert.equal(manifest.content_scripts.some((script) => script.js.includes('stremio-server.js')), false);
});

test('project includes both vendored licenses and M-Stream-Bridge inspiration credit', async () => {
  const notices = await readFile(new URL('../THIRD_PARTY_NOTICES.md', import.meta.url), 'utf8');
  const parserLicense = await readFile(new URL('../licenses/subsrt-ts-LICENSE', import.meta.url), 'utf8');
  const assLicense = await readFile(new URL('../licenses/ass-compiler-LICENSE', import.meta.url), 'utf8');
  assert.match(notices, /M-Stream-Bridge/);
  assert.ok(parserLicense.length > 100);
  assert.ok(assLicense.length > 100);
});

test('source checkout includes vendored parser files required by extension imports', async () => {
  const parser = await readFile(new URL('../extension/vendor/subsrt-ts/dist/subsrt.js', import.meta.url), 'utf8');
  const compiler = await readFile(new URL('../extension/vendor/ass-compiler/ass-compiler.js', import.meta.url), 'utf8');
  assert.match(parser, /format\/index/);
  assert.ok(compiler.length > 1000);
});

test('release host declares ESM independently of the installing user profile', async () => {
  const metadata = JSON.parse(await readFile(new URL('../host/package.json', import.meta.url), 'utf8'));
  const builder = await readFile(new URL('../scripts/build-release.mjs', import.meta.url), 'utf8');
  assert.equal(metadata.type, 'module');
  assert.match(builder, /addFile\('host\/package\.json'\)/);
});

test('release includes the existing-browser CDP verifier', async () => {
  const helper = await readFile(new URL('../Browser-Cdp.ps1', import.meta.url), 'utf8');
  const builder = await readFile(new URL('../scripts/build-release.mjs', import.meta.url), 'utf8');
  assert.match(helper, /Get-ExistingBrowserCdpStatus/);
  assert.match(builder, /'Browser-Cdp\.ps1'/);
});
