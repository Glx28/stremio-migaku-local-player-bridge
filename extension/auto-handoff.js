import {
  extractSelectedPlayback,
  normalizeSubtitle,
  readBoundedResponseText,
  safeErrorSummary,
  subtitleAddressSpace,
  subtitlePermissionPattern,
} from './bridge.js';

const STREMIO_ORIGIN = 'https://web.stremio.com';
const HANDOFF_URL = 'http://127.0.0.1:3210/handoff';

export async function fetchStremioPageSubtitle(url, timeout, maxBytes, addressSpace, manual) {
  const permissionName = `${addressSpace}-network`;
  if (navigator.permissions?.query) {
    try {
      const permission = await navigator.permissions.query({ name: permissionName });
      if (permission.state === 'denied' || (permission.state === 'prompt' && !manual)) {
        return { ok: false, error: `Allow ${addressSpace} network access for Stremio, then retry.` };
      }
    } catch { /* Older browsers may not expose granular local-network permissions. */ }
  }
  let timer;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), timeout);
    const response = await fetch(url, {
      credentials: 'omit', cache: 'no-store', redirect: 'error',
      signal: controller.signal,
      targetAddressSpace: addressSpace,
    });
    if (!response.ok) return { ok: false, error: `Subtitle request failed (${response.status}).` };
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) return { ok: false, error: 'Subtitle file is too large.' };
    if (!response.body?.getReader) {
      const text = await response.text();
      if (new TextEncoder().encode(text).byteLength > maxBytes) return { ok: false, error: 'Subtitle file is too large.' };
      return { ok: true, text };
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    let text = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, error: 'Subtitle file is too large.' };
      }
      text += decoder.decode(value, { stream: true });
    }
    return { ok: true, text: text + decoder.decode() };
  } catch (error) {
    return { ok: false, error: error?.name === 'AbortError'
      ? 'Subtitle request timed out.'
      : 'Stremio could not read this local subtitle host; check its network access and CORS settings.' };
  } finally { clearTimeout(timer); }
}

export function createPageInspector(chromeApi, inspectStremioPage) {
  return async (tabId) => {
    const [result] = await chromeApi.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      func: inspectStremioPage,
    });
    return result?.result;
  };
}

export function createAutoHandoff({ chromeApi, inspectPage, getPreferences = async () => ({}), getPairingToken = async () => '', isCurrent = async () => true, fetchImpl = globalThis.fetch }) {
  const inFlight = new Set();
  const completed = new Map();

  return async function autoHandoff(sender, { manual = false } = {}) {
    const tabId = sender?.tab?.id;
    let pageUrl;
    try { pageUrl = new URL(sender?.tab?.url || sender?.url || ''); } catch { return { stop: true }; }
    if (!Number.isInteger(tabId) || pageUrl.origin !== STREMIO_ORIGIN || !pageUrl.hash.startsWith('#/player/')) return { stop: true };
    const route = pageUrl.hash;
    const initialPreferences = await getPreferences();
    if (initialPreferences.learningMode === 'disabled') return { stop: true, message: 'Learning mode is disabled.' };
    if (initialPreferences.learningMode === 'manual' && !manual) return { stop: true, message: 'Use Watch with Migaku to start this stream.' };
    if (inFlight.has(tabId)) return { retry: true };
    inFlight.add(tabId);
    try {
      const state = await inspectPage(tabId);
      if (!state || state.error || !state.selected?.stream) return { retry: true };

      const streamFingerprint = JSON.stringify([state.selected.stream.url, state.selected.stream.infoHash || '', state.selected.stream.name || '', state.selectedSubtitleId || '']);
      const attemptKey = `${route}\n${streamFingerprint}`;
      if (completed.get(tabId) === attemptKey) return { ok: true, alreadyOpened: true };
      const preferences = initialPreferences;
      let playback = extractSelectedPlayback(state, preferences);
      if (playback.error) return { stop: true, message: playback.error };
      const pairingToken = await getPairingToken();
      if (!/^[A-Za-z0-9_-]{40,64}$/.test(pairingToken)) return { stop: true, message: 'Pair the extension with the local host in extension Options first.' };
      const primaryPermission = subtitlePermissionPattern(playback.selectedSubtitle.url);
      if (!primaryPermission || !await chromeApi.permissions.contains({ origins: [primaryPermission] })) {
        const secondaryPermission = subtitlePermissionPattern(playback.secondarySubtitle?.url);
        const permissionOrigins = [...new Set([primaryPermission, secondaryPermission].filter(Boolean))];
        return { stop: true, needsSubtitlePermission: true, permissionOrigins };
      }
      async function downloadTrack(track, timeout) {
        const addressSpace = subtitleAddressSpace(track.url);
        let body;
        if (addressSpace) {
          let injected;
          try {
            [injected] = await chromeApi.scripting.executeScript({
              target: { tabId }, world: 'MAIN', func: fetchStremioPageSubtitle,
              args: [track.url, timeout, 4_000_000, addressSpace, manual],
            });
          } catch (error) {
            throw new Error(`Stremio local subtitle request failed: ${safeErrorSummary(error?.message) || 'page execution error'}`);
          }
          if (!injected?.result?.ok) throw new Error(injected?.result?.error || 'Stremio could not read this local subtitle.');
          body = injected.result.text;
        } else {
          let subtitleResponse;
          try {
            subtitleResponse = await fetchImpl(track.url, {
              credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeout),
            });
          } catch (error) {
            throw new Error(`${track.language || 'Selected'} subtitle fetch failed: ${safeErrorSummary(error?.message) || 'network error'}`);
          }
          body = await readBoundedResponseText(subtitleResponse, 4_000_000);
        }
        const subtitle = normalizeSubtitle(body, track.url);
        return { text: subtitle.text, format: subtitle.format, language: track.language, name: `${playback.title}.${track.language}.${subtitle.format}` };
      }
      async function downloadTranslation(track) {
        const permission = subtitlePermissionPattern(track?.url);
        if (permission && await chromeApi.permissions.contains({ origins: [permission] })) {
          return downloadTrack(track, 5_000);
        }
      }
      const [primary, translation] = await Promise.all([
        downloadTrack(playback.selectedSubtitle, 20_000),
        downloadTranslation(playback.secondarySubtitle).catch(() => undefined),
      ]);
      const currentPreferences = await getPreferences();
      if (currentPreferences.learningMode === 'disabled'
          || (currentPreferences.learningMode === 'manual' && !manual)
          || !await isCurrent(tabId, route, streamFingerprint)) return { retry: true, stale: true };
      const subtitles = translation ? [primary, translation] : [primary];
      let response;
      try {
        response = await fetchImpl(HANDOFF_URL, {
          method: 'POST', credentials: 'omit', redirect: 'error',
          headers: { 'Content-Type': 'application/json', 'X-Companion-Id': chromeApi.runtime.id, 'X-Bridge-Token': pairingToken },
          body: JSON.stringify({
            title: playback.title,
            streamUrl: playback.streamUrl,
            subtitleText: subtitles[0].text,
            subtitleFormat: subtitles[0].format,
            subtitleName: subtitles[0].name,
            subtitles,
            requiresHeaders: playback.requiresHeaders,
          }),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (error) {
        throw new Error(`Local Migaku bridge request failed: ${safeErrorSummary(error?.message) || 'network error'}`);
      }
      const result = await response.json();
      if (response.status === 409 || result?.busy) return { retry: true, busy: true };
      if (!response.ok || !result?.ok) throw new Error(result?.error || 'Local Migaku handoff failed.');
      if (!await isCurrent(tabId, route, streamFingerprint)) return { retry: true, stale: true };
      completed.set(tabId, attemptKey);
      return { ok: true, subtitleFileCount: result.subtitleFileCount || subtitles.length,
        ...(Number.isInteger(result.sentSubtitleCount) ? { sentSubtitleCount: result.sentSubtitleCount } : {}),
        ...(Number.isInteger(result.subtitleCueTrackCount) ? { subtitleCueTrackCount: result.subtitleCueTrackCount } : {}),
        ...(Number.isInteger(result.acceptedSubtitleCount) ? { acceptedSubtitleCount: result.acceptedSubtitleCount } : {}),
        ...(preferences.translationLanguage !== 'none' ? { secondarySubtitleAvailable: Boolean(translation) } : {}),
        ...(Number.isInteger(result.unmatchedSubtitleCount) ? { unmatchedSubtitleCount: result.unmatchedSubtitleCount } : {}) };
    } catch (error) {
      return { stop: true, message: safeErrorSummary(error?.message) || 'Automatic Migaku handoff failed.' };
    } finally {
      inFlight.delete(tabId);
    }
  };
}
