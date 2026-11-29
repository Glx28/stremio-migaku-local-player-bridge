import { createAutoHandoff, createPageInspector } from './auto-handoff.js';
import { DEFAULT_LEARNING_PREFERENCES, inspectStremioPage, normalizeLearningPreferences } from './bridge.js';
import { validateSubtitlePermissionOrigins } from './permissions.js';

const STREMIO_ORIGIN = 'https://web.stremio.com';
const inspectPage = createPageInspector(chrome, inspectStremioPage);
const autoHandoff = createAutoHandoff({
  chromeApi: chrome,
  getPreferences: async () => normalizeLearningPreferences(await chrome.storage.local.get(DEFAULT_LEARNING_PREFERENCES)),
  getPairingToken: async () => (await chrome.storage.local.get('pairingToken')).pairingToken || '',
  inspectPage,
  isCurrent: async (tabId, route, fingerprint) => {
    let tab;
    try { tab = await chrome.tabs.get(tabId); } catch { return false; }
    if (!tab?.url || new URL(tab.url).origin !== STREMIO_ORIGIN || new URL(tab.url).hash !== route) return false;
    const state = await inspectPage(tabId);
    if (!state?.selected?.stream) return false;
    return JSON.stringify([state.selected.stream.url, state.selected.stream.infoHash || '', state.selected.stream.name || '', state.selectedSubtitleId || '']) === fingerprint;
  },
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const senderUrls = [sender.documentUrl, sender.url, sender.tab?.url].filter(Boolean);
  const trustedStremioSender = senderUrls.some((url) => {
    try { return new URL(url).origin === STREMIO_ORIGIN; } catch { return false; }
  });
  if (!trustedStremioSender) return;
  if (message?.type === 'request-subtitle-permission') {
    const senderUrl = senderUrls.map((value) => {
      try { return new URL(value); } catch { return null; }
    }).find((value) => value?.origin === STREMIO_ORIGIN && value.hash.startsWith('#/player/'));
    if (!senderUrl) {
      sendResponse({ granted: false });
      return false;
    }
    const origins = validateSubtitlePermissionOrigins(message.origins);
    if (!origins || !Number.isInteger(sender.tab?.id)) {
      sendResponse({ granted: false });
      return false;
    }
    const params = new URLSearchParams({
      tabId: String(sender.tab.id),
      route: senderUrl.hash,
      manual: message.manual === true ? '1' : '0',
      origins: JSON.stringify(origins),
    });
    chrome.tabs.create({ url: chrome.runtime.getURL(`permission-approval.html?${params}`) })
      .then(() => sendResponse({ approvalOpened: true }))
      .catch(() => sendResponse({ granted: false }));
    return true;
  }
  if (message?.type === 'auto-handoff-stremio') {
    autoHandoff(sender, { manual: message.manual === true }).then(sendResponse).catch(() => sendResponse({ stop: true, message: 'Automatic Migaku handoff failed.' }));
    return true;
  }
});
