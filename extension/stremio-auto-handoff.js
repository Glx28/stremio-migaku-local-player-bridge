const PLAYER_ROUTE = '#/player/';
const MAX_ATTEMPTS = 40;
let activeRoute = '';
let attempts = 0;
let retryTimer;
let pauseRequestedRoute = '';
let pauseRequestedAt = 0;
let modeGeneration = 0;
let manualButton;
let returnSession;

function showStatus(message, kind = 'info') {
  let banner = document.getElementById('migaku-stremio-handoff-status');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'migaku-stremio-handoff-status';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');
    banner.style.cssText = 'position:fixed;z-index:2147483647;right:18px;bottom:18px;max-width:360px;padding:12px 16px;border-radius:10px;background:#171923;color:#f7f7fb;box-shadow:0 4px 20px #0008;font:14px/1.4 system-ui,sans-serif';
    document.documentElement.append(banner);
  }
  banner.textContent = message;
  banner.dataset.kind = kind;
  clearTimeout(banner._migakuTimer);
  const timeout = kind === 'return' ? 0 : kind === 'success' ? 20000 : ['manual', 'permission'].includes(kind) ? 120000 : 12000;
  if (timeout) banner._migakuTimer = setTimeout(() => banner.remove(), timeout);
}

function showPermissionAction(route, origins, manual) {
  const hosts = [...new Set((origins || []).map((origin) => {
    try { return new URL(origin.replace(/\/\*$/, '/')).host; } catch { return ''; }
  }).filter(Boolean))];
  if (!hosts.length) {
    showStatus('Subtitle access is required. Open the Migaku companion to approve the subtitle host, then retry.', 'permission');
    return;
  }
  showStatus(`Allow Migaku to read subtitles from ${hosts.join(', ')}? This grants access only to these hosts.`, 'permission');
  const banner = document.getElementById('migaku-stremio-handoff-status');
  const button = document.createElement('button');
  manualButton = button;
  button.type = 'button';
  button.textContent = 'Allow subtitle access';
  button.style.cssText = 'display:block;margin-top:8px;padding:8px 12px;border:0;border-radius:7px;background:#5275db;color:white;font:600 13px system-ui,sans-serif;cursor:pointer';
  button.addEventListener('click', () => {
    if (route !== location.hash) return;
    button.disabled = true;
    button.textContent = 'Requesting access…';
    chrome.runtime.sendMessage({ type: 'request-subtitle-permission', origins, manual }, (result) => {
      if (chrome.runtime.lastError || route !== location.hash) return;
      if (result?.approvalOpened) {
        button.disabled = true;
        button.textContent = 'Approve subtitle access in the opened tab';
        return;
      }
      if (!result?.granted) {
        button.disabled = false;
        button.textContent = 'Retry subtitle access';
        return;
      }
      button.remove();
      requestAutomaticHandoff(route, manual);
    });
  });
  banner.append(button);
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type !== 'subtitle-permission-result' || message.granted !== true
      || message.route !== location.hash || !message.route?.startsWith(PLAYER_ROUTE)) return;
  requestAutomaticHandoff(message.route, message.manual === true);
});

function showManualAction(route) {
  showStatus('Manual learning mode · start this stream in Migaku when ready.', 'manual');
  const banner = document.getElementById('migaku-stremio-handoff-status');
  const button = document.createElement('button');
  manualButton = button;
  button.type = 'button';
  button.textContent = 'Watch with Migaku';
  button.style.cssText = 'display:block;margin-top:8px;padding:8px 12px;border:0;border-radius:7px;background:#5275db;color:white;font:600 13px system-ui,sans-serif;cursor:pointer';
  button.addEventListener('click', () => {
    if (route !== location.hash) return;
    button.disabled = true;
    button.textContent = 'Opening Migaku…';
    requestAutomaticHandoff(route, true);
  });
  banner.append(button);
}

function visibleStremioVideos() {
  const roots = [document];
  const visited = new Set();
  const videos = new Set();
  while (roots.length) {
    const root = roots.pop();
    if (!root || visited.has(root)) continue;
    visited.add(root);
    try {
      for (const video of root.querySelectorAll('video')) videos.add(video);
      for (const element of root.querySelectorAll('*')) {
        if (element.shadowRoot) roots.push(element.shadowRoot);
        if (element.tagName === 'IFRAME' && element.contentDocument) roots.push(element.contentDocument);
      }
    } catch { /* A cross-origin frame may not expose its document. */ }
  }
  return [...videos].filter((video) => {
    const rect = video.getBoundingClientRect?.();
    if (!rect || rect.width <= 0 || rect.height <= 0 || video.getClientRects?.().length === 0) return false;
    try {
      const style = getComputedStyle(video);
      return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
    } catch { return true; }
  });
}

function rememberPausedPosition(route, videos) {
  const entries = videos.map((video) => ({
    video,
    position: Number.isFinite(video.currentTime) ? video.currentTime : null,
    source: String(video.currentSrc || video.src || ''),
  }));
  returnSession = { route, entries };
}

function formatPosition(position) {
  if (!Number.isFinite(position) || position < 0) return '';
  const totalSeconds = Math.floor(position);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  return hours
    ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function showReturnAction(route, message) {
  showStatus(`${message} Stremio playback paused.`, 'return');
  const banner = document.getElementById('migaku-stremio-handoff-status');
  const position = returnSession?.route === route
    ? returnSession.entries.find((entry) => Number.isFinite(entry.position))?.position
    : null;
  const button = document.createElement('button');
  manualButton = button;
  button.type = 'button';
  button.textContent = `Return to Stremio${formatPosition(position) ? ` · ${formatPosition(position)}` : ''}`;
  button.style.cssText = 'display:block;margin-top:8px;padding:8px 12px;border:0;border-radius:7px;background:#5275db;color:white;font:600 13px system-ui,sans-serif;cursor:pointer';
  button.addEventListener('click', () => {
    if (route !== location.hash || returnSession?.route !== route) return;
    button.disabled = true;
    button.textContent = 'Resuming Stremio…';
    void resumeStremioPlayback(route).then((result) => {
      if (result.ok) {
        returnSession = null;
        pauseRequestedRoute = '';
        showStatus(`Stremio resumed${formatPosition(result.position) ? ` at ${formatPosition(result.position)}` : ''}.`, 'success');
        return;
      }
      showReturnAction(route, 'Stremio is still paused. Return could not be verified; retry when ready.');
    });
  });
  banner.append(button);
}

function isSeekable(video, position) {
  try {
    for (let index = 0; index < video.seekable.length; index += 1) {
      if (position >= video.seekable.start(index) && position <= video.seekable.end(index)) return true;
    }
  } catch { /* No readable seek ranges. */ }
  return false;
}

function waitForSeek(video, position) {
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener?.('seeked', onSeeked);
      resolve(ok && Number.isFinite(video.currentTime) && Math.abs(video.currentTime - position) <= 0.75);
    };
    const onSeeked = () => finish(true);
    video.addEventListener?.('seeked', onSeeked, { once: true });
    timer = setTimeout(() => finish(false), 3000);
    try {
      video.currentTime = position;
      if (!video.seeking && Math.abs(video.currentTime - position) <= 0.75) finish(true);
    } catch { finish(false); }
  });
}

async function resumeStremioPlayback(route) {
  const session = returnSession;
  if (route !== location.hash || session?.route !== route || !session.entries.length) return { ok: false };
  const visibleVideos = visibleStremioVideos();
  const entries = session.entries.filter(({ video }) => visibleVideos.includes(video));
  if (entries.length !== session.entries.length || entries.some(({ video, source }) =>
    !video.paused || (source && String(video.currentSrc || video.src || '') !== source))) return { ok: false };
  if (entries.some(({ video, position }) => Number.isFinite(position)
      && Math.abs(video.currentTime - position) > 0.75 && !isSeekable(video, position))) return { ok: false };
  const seeks = entries.map(({ video, position }) => {
    if (!Number.isFinite(position) || Math.abs(video.currentTime - position) <= 0.75) return Promise.resolve(true);
    return waitForSeek(video, position);
  });
  const playResults = entries.map(({ video }) => {
    try { return Promise.resolve(video.play()); } catch { return Promise.reject(new Error('play failed')); }
  });
  const seekResults = await Promise.all(seeks);
  const results = await Promise.allSettled(playResults);
  if (seekResults.some((ok) => !ok) || results.some((result) => result.status === 'rejected')
      || entries.some(({ video }) => video.paused)) {
    for (const { video } of entries) video.pause();
    return { ok: false };
  }
  const position = entries.find(({ position }) => Number.isFinite(position))?.position;
  return { ok: true, position };
}

function pauseStremioPlayback(route) {
  const visibleVideos = visibleStremioVideos();
  if (pauseRequestedRoute === route) {
    if (visibleVideos.length > 0 && visibleVideos.every((video) => video.paused === true)) {
      if (returnSession?.route !== route) rememberPausedPosition(route, visibleVideos);
      return true;
    }
    if (Date.now() - pauseRequestedAt < 1000) return false;
    for (const video of visibleVideos) if (!video.paused) video.pause();
    return visibleVideos.length > 0 && visibleVideos.every((video) => video.paused === true);
  }
  const activeVideos = visibleVideos.filter((video) => !video.paused);
  for (const video of activeVideos) {
    let element = video;
    for (let depth = 0; element && depth < 16; depth += 1) {
      const propsKey = Object.keys(element).find((key) => key.startsWith('__reactProps$'));
      const onClick = propsKey && element[propsKey]?.onClick;
      if (typeof onClick === 'function') {
        try {
          // Stremio's player owns pause state; call its React control so the
          // UI and underlying video stay in sync. Walk from the live video
          // through its ancestors instead of depending on CSS-module classes.
          onClick();
          pauseRequestedRoute = route;
          pauseRequestedAt = Date.now();
          return false;
        } catch { /* Fall back to pausing the visible media element directly. */ }
      }
      const treeRoot = element.getRootNode?.();
      element = element.parentElement || treeRoot?.host || null;
    }
  }
  for (const video of activeVideos) video.pause();
  const paused = activeVideos.length > 0 && activeVideos.every((video) => video.paused === true);
  if (paused) rememberPausedPosition(route, visibleVideos);
  return paused;
}

function pauseAfterHandoff(message, route, remaining = 12) {
  if (location.hash !== route) return;
  if (pauseStremioPlayback(route)) {
    showReturnAction(route, message);
    return;
  }
  if (remaining > 0) {
    showStatus(`${message} Waiting for Stremio’s player to become pausable…`, 'info');
    setTimeout(() => pauseAfterHandoff(message, route, remaining - 1), 250);
    return;
  }
  showStatus(`${message} Stremio player could not be paused automatically.`, 'error');
}

function requestAutomaticHandoff(route, manual = false) {
  if (route !== activeRoute || attempts >= MAX_ATTEMPTS) return;
  const requestGeneration = modeGeneration;
  attempts += 1;
  chrome.runtime.sendMessage({ type: 'auto-handoff-stremio', manual }, (result) => {
    if (requestGeneration !== modeGeneration) return;
    if (route !== location.hash || route !== activeRoute) return;
    if (chrome.runtime.lastError) return scheduleRetry(route);
    if (result?.ok) {
      if (manualButton) { manualButton.disabled = false; manualButton.textContent = 'Watch with Migaku'; }
      const subtitleCount = Number(result.sentSubtitleCount ?? result.subtitleFileCount);
      const acceptedSubtitleCount = Number(result.acceptedSubtitleCount);
      const cueTrackCount = Number(result.subtitleCueTrackCount);
      const sentDescription = subtitleCount === 1 ? '1 subtitle file sent' : `${subtitleCount} subtitle files sent`;
      const subtitleStatus = Number.isInteger(acceptedSubtitleCount)
        ? ` ${sentDescription}; ${acceptedSubtitleCount} accepted by Migaku, active track${acceptedSubtitleCount === 1 ? '' : 's'} unconfirmed.`
        : Number.isInteger(cueTrackCount)
          ? cueTrackCount > 0
            ? ` ${sentDescription}; ${cueTrackCount} cue-bearing track${cueTrackCount === 1 ? '' : 's'} loaded; active display unconfirmed.`
            : ` ${sentDescription}; cue-bearing tracks not confirmed.`
          : subtitleCount > 0
            ? ` ${sentDescription}; active tracks unconfirmed.`
            : '';
      const translationStatus = result?.secondarySubtitleAvailable === false
        ? ' Translation subtitle was unavailable; the target subtitle is still playing.' : '';
      pauseAfterHandoff(`Opened in Migaku.${subtitleStatus}${translationStatus}`, route);
      return;
    }
    if (result?.needsSubtitlePermission) {
      showPermissionAction(route, result.permissionOrigins, manual);
      return;
    }
    if (result?.stop) {
      if (manualButton) { manualButton.disabled = false; manualButton.textContent = 'Retry with Migaku'; }
      showStatus(result.message || 'Could not open this stream in Migaku.', 'error');
      return;
    }
    if (manual && manualButton) { manualButton.disabled = false; manualButton.textContent = 'Retry with Migaku'; }
    scheduleRetry(route);
  });
}

function scheduleRetry(route) {
  if (attempts >= MAX_ATTEMPTS) {
    showStatus('Stream did not become available to the Migaku companion. Try its toolbar button once playback loads.', 'error');
    return;
  }
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => requestAutomaticHandoff(route), 500);
}

function observePlayerRoute() {
  const route = location.hash;
  if (!route.startsWith(PLAYER_ROUTE)) {
    activeRoute = '';
    manualButton = null;
    attempts = 0;
    pauseRequestedRoute = '';
    pauseRequestedAt = 0;
    returnSession = null;
    clearTimeout(retryTimer);
    document.getElementById('migaku-stremio-handoff-status')?.remove();
    return;
  }
  if (route === activeRoute) return;
  activeRoute = route;
  manualButton = null;
  attempts = 0;
  pauseRequestedRoute = '';
  pauseRequestedAt = 0;
  returnSession = null;
  clearTimeout(retryTimer);
  chrome.storage.local.get({ learningMode: 'automatic' }).then(({ learningMode }) => {
    if (route !== location.hash || route !== activeRoute) return;
    if (learningMode === 'automatic') requestAutomaticHandoff(route);
    else if (learningMode === 'manual') showManualAction(route);
    else document.getElementById('migaku-stremio-handoff-status')?.remove();
  }).catch(() => requestAutomaticHandoff(route));
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local' || !changes.learningMode || !location.hash.startsWith(PLAYER_ROUTE)) return;
  modeGeneration += 1;
  clearTimeout(retryTimer);
  attempts = 0;
  const route = location.hash;
  activeRoute = '';
  observePlayerRoute();
});

addEventListener('hashchange', observePlayerRoute);
addEventListener('popstate', observePlayerRoute);
addEventListener('focus', observePlayerRoute);
// Stremio can update its hash route with history.pushState/replaceState.
// Those calls do not emit hashchange/popstate, and patching History in an
// isolated content-script world does not observe page-world calls. Poll only
// the cheap route string so every SPA route transition is still detected.
setInterval(observePlayerRoute, 500);
observePlayerRoute();
