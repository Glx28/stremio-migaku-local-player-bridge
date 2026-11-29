import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { createMigakuCdpHost } from '../extension/cdp-host.mjs';

const extensionId = 'a'.repeat(32);
const pairingToken = 'x'.repeat(43);
const origin = `chrome-extension://${extensionId}`;
const subtitle = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n';

async function createHost(evaluate = async () => ({ trackSummary: [{ cueCount: 1 }] })) {
  let received;
  const server = createMigakuCdpHost({
    extensionId,
    migakuExtensionId: 'b'.repeat(32),
    pairingToken,
    activePortFile: 'C:\\existing-profile\\DevToolsActivePort',
    cdpPort: 9222,
    port: 0,
    openTarget: async () => ({ targetId: 'migaku-target' }),
    evaluate: async (target, payload) => {
      received = { target, payload };
      return evaluate(target, payload);
    },
  });
  await once(server, 'listening');
  const address = server.address();
  return { server, url: `http://127.0.0.1:${address.port}`, get received() { return received; } };
}

function headers(extra = {}) {
  return { Origin: origin, 'X-Companion-Id': extensionId, 'X-Bridge-Token': pairingToken, ...extra };
}

test('host requires exact extension origin and pairing token before handoff', async (t) => {
  const host = await createHost();
  t.after(() => new Promise((resolve) => host.server.close(resolve)));
  const payload = { streamUrl: 'https://media.example/title.mp4', title: 'Title', subtitles: [{ text: subtitle, format: 'vtt' }] };

  const preflight = await fetch(`${host.url}/handoff`, { method: 'OPTIONS', headers: { Origin: origin } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers'), /X-Bridge-Token/i);

  const badOrigin = await fetch(`${host.url}/handoff`, {
    method: 'POST', headers: headers({ Origin: 'chrome-extension://invalid' }), body: JSON.stringify(payload),
  });
  assert.equal(badOrigin.status, 403);

  const missingToken = await fetch(`${host.url}/handoff`, {
    method: 'POST', headers: headers({ 'X-Bridge-Token': '' }), body: JSON.stringify(payload),
  });
  assert.equal(missingToken.status, 403);

  const response = await fetch(`${host.url}/handoff`, { method: 'POST', headers: headers(), body: JSON.stringify(payload) });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.ok, true);
  assert.equal(result.subtitleCueTrackCount, 1);
  assert.equal(host.received.payload.streamUrl, payload.streamUrl);
  assert.equal(host.received.payload.subtitles[0].text, subtitle.trimEnd());
  assert.doesNotMatch(JSON.stringify(result), /media\.example|WEBVTT|Hello/);
});

test('host rejects malformed media and requires loopback host header', async (t) => {
  const host = await createHost();
  t.after(() => new Promise((resolve) => host.server.close(resolve)));
  const response = await fetch(`${host.url}/handoff`, {
    method: 'POST', headers: headers(),
    body: JSON.stringify({ streamUrl: 'https://a:b@media.example/video.mp4', subtitles: [{ text: subtitle, format: 'vtt' }] }),
  });
  assert.equal(response.status, 400);
  const port = Number(new URL(host.url).port);
  const badHostStatus = await new Promise((resolve, reject) => {
    const request = httpRequest({ hostname: '127.0.0.1', port, path: '/health', headers: { Host: 'localhost:3210' } }, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
    });
    request.on('error', reject);
    request.end();
  });
  assert.equal(badHostStatus, 403);
});

test('host configuration refuses missing or malformed local pairing', () => {
  assert.throws(() => createMigakuCdpHost(), /configuration is incomplete/);
});
