import test from 'node:test';
import assert from 'node:assert/strict';
import { extractSelectedPlayback, normalizeSubtitle, validateInvocation } from '../extension/bridge.js';
import { normalizeHandoffPayload, playerPageUrl, validateOrigin, validatePairingToken } from '../extension/cdp-host.mjs';

const extensionId = 'a'.repeat(32);
const migakuId = 'b'.repeat(32);
const cue = '1\n00:00:01,000 --> 00:00:02,000\nBonjour\n';

test('selects Stremio stream and requested subtitle tracks', () => {
  const result = extractSelectedPlayback({
    title: 'Sintel',
    selected: { stream: { url: 'https://media.example/video.mp4', subtitles: [
      { id: 'fr', lang: 'fr', label: 'French', url: 'https://subs.example/fr.srt' },
      { id: 'en', lang: 'en', label: 'English', url: 'https://subs.example/en.srt' },
    ] } },
    selectedSubtitleId: 'fr',
  }, { learningMode: 'manual', targetLanguage: 'fr', translationLanguage: 'en' });

  assert.equal(result.streamUrl, 'https://media.example/video.mp4');
  assert.equal(result.selectedSubtitle.id, 'fr');
  assert.equal(result.secondarySubtitle.id, 'en');
  assert.equal(result.preferences.learningMode, 'manual');
});

test('rejects streams without readable subtitles and streams needing headers', () => {
  const state = { selected: { stream: { url: 'https://media.example/video.mp4', subtitles: [] } } };
  assert.match(extractSelectedPlayback(state).error, /no readable/);
  assert.match(extractSelectedPlayback({ ...state, requiresHeaders: true }).error, /request headers/);
});

test('validates Stremio invocation, pairing origin, and pairing token', () => {
  assert.equal(validateInvocation({ url: 'https://web.stremio.com/#/player' }), null);
  assert.match(validateInvocation({ url: 'https://example.com/' }), /Stremio Web/);
  assert.equal(validateOrigin(`chrome-extension://${extensionId}`, extensionId), true);
  assert.equal(validateOrigin(`chrome-extension://${'c'.repeat(32)}`, extensionId), false);
  assert.equal(validatePairingToken('x'.repeat(43), 'x'.repeat(43)), true);
  assert.equal(validatePairingToken('x'.repeat(43), 'y'.repeat(43)), false);
  assert.equal(validatePairingToken('é'.repeat(43), 'x'.repeat(43)), false);
  assert.equal(playerPageUrl(migakuId), `chrome-extension://${migakuId}/pages/player/index.html`);
  assert.throws(() => playerPageUrl(''), /Configure the Migaku extension ID/);
});

test('normalizes subtitle payload and rejects credentials in stream URL', () => {
  const normalized = normalizeHandoffPayload({
    streamUrl: 'https://media.example/video.mp4', title: 'Sintel',
    subtitles: [{ text: cue, format: 'srt', language: 'fr', name: 'sintel.fr.srt' }],
  });
  assert.equal(normalized.subtitles[0].language, 'fr');
  assert.equal(normalizeSubtitle(cue, 'caption.srt').cueCount, 1);
  assert.throws(() => normalizeHandoffPayload({
    streamUrl: 'https://user:password@media.example/video.mp4', subtitles: [{ text: cue, format: 'srt' }],
  }), /HTTP\(S\) streams only/);
});
