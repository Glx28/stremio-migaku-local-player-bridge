import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

async function loadOptions(initial = {}) {
  const elements = new Map();
  const getElementById = (id) => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', dataset: {}, listeners: {},
      addEventListener(name, callback) { this.listeners[name] = callback; },
      focus() { this.focused = true; },
    });
    return elements.get(id);
  };
  const storage = { ...initial };
  const chrome = { storage: { local: {
    async get(key) { return typeof key === 'string' ? { [key]: storage[key] } : { ...storage }; },
    async set(value) { Object.assign(storage, value); },
    async remove(key) { delete storage[key]; },
  } } };
  const source = await readFile(new URL('../extension/options.js', import.meta.url), 'utf8');
  vm.runInNewContext(source, { document: { getElementById }, chrome });
  await Promise.resolve();
  return { elements, storage };
}

test('options saves a masked-format token only after explicit submission', async () => {
  const { elements, storage } = await loadOptions();
  const input = elements.get('pairingToken');
  input.value = 'A'.repeat(43);
  await elements.get('pairingForm').listeners.submit({ preventDefault() {} });
  assert.equal(storage.pairingToken, 'A'.repeat(43));
  assert.equal(input.value, '');
  assert.equal(elements.get('pairingStatus').textContent, 'Pairing saved in this browser.');
});

test('options rejects malformed token and can remove pairing without touching other preferences', async () => {
  const { elements, storage } = await loadOptions({ pairingToken: 'B'.repeat(43), learningMode: 'manual' });
  elements.get('pairingToken').value = 'not-a-token';
  await elements.get('pairingForm').listeners.submit({ preventDefault() {} });
  assert.equal(storage.pairingToken, 'B'.repeat(43));
  assert.equal(elements.get('pairingToken').focused, true);
  await elements.get('clearPairing').listeners.click();
  assert.equal('pairingToken' in storage, false);
  assert.equal(storage.learningMode, 'manual');
});
