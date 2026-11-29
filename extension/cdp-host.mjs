import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIGAKU_PLAYER_PATH, migakuInjection, normalizeSubtitle, safeErrorSummary } from './bridge.js';

export const HOST = '127.0.0.1';
export const PORT = 3210;
export const DEFAULT_CDP_PORT = 9222;
const MAX_BODY = 10_000_000;

export function playerPageUrl(migakuExtensionId) {
  if (!/^[a-p]{32}$/.test(String(migakuExtensionId || ''))) throw new Error('Configure the Migaku extension ID in setup.');
  return `chrome-extension://${migakuExtensionId}${MIGAKU_PLAYER_PATH}`;
}

export function parseDevToolsActivePort(content, expectedPort) {
  const [portText, path] = String(content).trim().split(/\s+/);
  if (!/^\d+$/.test(portText || '') || Number(portText) !== Number(expectedPort)) {
    throw new Error('DevToolsActivePort does not match the configured CDP port.');
  }
  if (!/^\/devtools\/browser\/[0-9a-f-]{36}$/i.test(path || '')) {
    throw new Error('Invalid browser WebSocket path.');
  }
  return `ws://127.0.0.1:${portText}${path}`;
}

export function parseDevToolsWebSocketUrl(value, expectedPort) {
  let endpoint;
  try { endpoint = new URL(value); } catch { throw new Error('Invalid browser WebSocket URL.'); }
  if (endpoint.protocol !== 'ws:' || endpoint.hostname !== '127.0.0.1' || Number(endpoint.port) !== Number(expectedPort)
      || !/^\/devtools\/browser(?:\/[0-9a-f-]{36})?$/i.test(endpoint.pathname)
      || endpoint.search || endpoint.hash || endpoint.username || endpoint.password) {
    throw new Error('Browser WebSocket URL does not match the configured loopback endpoint.');
  }
  return endpoint.href;
}

export function validateOrigin(origin, extensionId) {
  return /^[a-p]{32}$/.test(String(extensionId || '')) && origin === `chrome-extension://${extensionId}`;
}

export function validatePairingToken(supplied, expected) {
  if (typeof supplied !== 'string' || typeof expected !== 'string'
      || !/^[A-Za-z0-9_-]{40,64}$/.test(expected)
      || !/^[A-Za-z0-9_-]{40,64}$/.test(supplied) || supplied.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

function isLoopbackRequest(request, host = HOST, port = PORT) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress)
    && request.headers.host === `${host}:${port}`;
}

function validateHostConfig(config) {
  return Boolean(config && /^[a-p]{32}$/.test(config.extensionId || '')
    && /^[a-p]{32}$/.test(config.migakuExtensionId || '')
    && /^[A-Za-z0-9_-]{40,64}$/.test(config.pairingToken || '')
    && Number.isInteger(config.cdpPort) && config.cdpPort >= 1024 && config.cdpPort <= 65535
    && typeof config.activePortFile === 'string' && config.activePortFile.length < 1024);
}

export function cdpCommandError(method, error) {
  const safeMethod = /^[A-Za-z][A-Za-z0-9.]{0,79}$/.test(String(method || '')) ? method : 'unknown';
  const code = Number.isInteger(error?.code) ? ` (code ${error.code})` : '';
  return `Browser remote-debugging command failed: ${safeMethod}${code}.`;
}

export function normalizeHandoffPayload(input) {
  if (!input || input.requiresHeaders === true) throw new Error('Streams requiring request headers are not supported.');
  let stream;
  try { stream = new URL(input.streamUrl); } catch { throw new Error('Invalid HTTP(S) stream URL.'); }
  if (!['http:', 'https:'].includes(stream.protocol) || stream.username || stream.password || stream.hash) throw new Error('HTTP(S) streams only.');
  const entries = Array.isArray(input.subtitles) && input.subtitles.length
    ? input.subtitles.slice(0, 2)
    : [{ text: input.subtitleText, format: input.subtitleFormat, name: input.subtitleName, language: '' }];
  if (!entries.length || entries.some((entry) => typeof entry?.text !== 'string')) throw new Error('A subtitle file is required.');
  const subtitles = entries.map((entry) => {
    const subtitle = normalizeSubtitle(entry.text, entry.name || entry.format || '');
    if (subtitle.format !== 'srt' && subtitle.format !== 'vtt') throw new Error('Subtitle must be SRT or WebVTT.');
    return { text: subtitle.text, format: subtitle.format,
      name: String(entry.name || `Migaku.${subtitle.format}`).replace(/[\\/:*?"<>|]/g, '_').slice(0, 200),
      language: String(entry.language || '').slice(0, 32) };
  });
  return {
    title: String(input.title || 'Stremio video').slice(0, 200),
    filename: String(input.filename || input.title || 'Stremio stream')
      .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 200),
    streamUrl: stream.href,
    subtitleText: subtitles[0].text,
    subtitleFormat: subtitles[0].format,
    subtitleName: subtitles[0].name,
    subtitles,
  };
}

function jsonResponse(response, status, body, origin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Companion-Id, X-Bridge-Token',
    'Access-Control-Allow-Private-Network': 'true',
    'Vary': 'Origin',
  };
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  response.writeHead(status, headers);
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error('Handoff payload too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function locateMigakuTarget(send, targetUrl) {
  const expected = new URL(targetUrl);
  const matches = (target) => {
    if (target?.type !== 'page' || typeof target.url !== 'string') return false;
    try { const url = new URL(target.url); return url.origin === expected.origin && url.pathname === expected.pathname; }
    catch { return false; }
  };
  const { targetInfos = [] } = await send('Target.getTargets', {});
  let target = targetInfos.find((item) => matches(item) && !new URL(item.url).searchParams.has('videoId'))
    || targetInfos.find(matches);
  if (!target) {
    const created = await send('Target.createTarget', { url: targetUrl, background: true });
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const { targetInfos: current = [] } = await send('Target.getTargets', {});
      target = current.find((item) => item.targetId === created.targetId && matches(item));
      if (target) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!target) throw new Error('Migaku player tab did not open.');
  }
  const attached = await send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  if (!attached?.sessionId) throw new Error('Could not attach to the Migaku player tab.');
  return { ...target, sessionId: attached.sessionId };
}

function connectCdp(webSocketUrl) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(webSocketUrl);
    let nextId = 0;
    let closed = false;
    const pending = new Map();
    const listeners = new Set();
    const timer = setTimeout(() => { socket.close(); reject(new Error('Browser remote-debugging connection timed out.')); }, 30_000);
    socket.addEventListener('open', () => {
      clearTimeout(timer);
      socket.addEventListener('message', (event) => {
        let message;
        try { message = JSON.parse(String(event.data)); } catch { return; }
        if (message.id) {
          const item = pending.get(message.id);
          if (item) { pending.delete(message.id); clearTimeout(item.timer); message.error ? item.reject(new Error(cdpCommandError(item.method, message.error))) : item.resolve(message.result); }
        } else for (const listener of listeners) listener(message);
      });
      socket.addEventListener('close', () => {
        closed = true;
        for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error('Browser remote-debugging connection closed.')); }
        pending.clear();
      });
      resolve({
        get closed() { return closed; },
        send(method, params = {}, sessionId) {
          return new Promise((resolveCommand, rejectCommand) => {
            const id = ++nextId;
            const commandTimer = setTimeout(() => { pending.delete(id); rejectCommand(new Error('Migaku player response timed out.')); }, 45_000);
            pending.set(id, { resolve: resolveCommand, reject: rejectCommand, timer: commandTimer, method });
            socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
          });
        },
        onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        close() { socket.close(); },
      });
    }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Could not connect to browser remote debugging.')); }, { once: true });
  });
}

async function getBrowserTarget(cdpWebSocketUrl, cdp = null, targetUrl) {
  const client = cdp || await connectCdp(cdpWebSocketUrl);
  try {
    const target = await locateMigakuTarget(client.send, targetUrl);
    // A background Migaku tab can throttle its player timers and media events.
    // Activate it only when a handoff is ready to run, then attach/evaluate.
    await client.send('Target.activateTarget', { targetId: target.targetId });
    return { ...target, playerUrl: targetUrl, cdp: client, cdpWebSocketUrl };
  } catch (error) { if (!cdp) client.close(); throw error; }
}

export async function activePortEndpoint(cdpPort, {
  requestVersion = (url) => fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(1500) }),
  readEndpointFile = (path) => readFile(path, 'utf8'),
  activePortFile,
} = {}) {
  let response;
  try {
    response = await requestVersion(`http://127.0.0.1:${cdpPort}/json/version`);
  } catch {}
  if (response?.ok) {
    const version = await response.json();
    if (version?.webSocketDebuggerUrl) return parseDevToolsWebSocketUrl(version.webSocketDebuggerUrl, cdpPort);
  }
  for (const path of [activePortFile].filter(Boolean)) {
    try { return parseDevToolsActivePort(await readEndpointFile(path), cdpPort); }
    catch (error) {
      if (error?.code === 'ENOENT') continue;
      if (String(error?.message).includes('does not match')) continue;
      throw error;
    }
  }
  return null;
}

export function createPersistentCdpTargetOpener({
  cdpHost = HOST,
  cdpPort = DEFAULT_CDP_PORT,
  activePortFile,
  migakuExtensionId,
  getEndpoint = (port) => activePortEndpoint(port, { activePortFile }),
  connect = connectCdp,
  locate = locateMigakuTarget,
} = {}) {
  let client;
  let connecting;
  const cdpOrigin = `http://${cdpHost}:${cdpPort}`;
  const targetUrl = playerPageUrl(migakuExtensionId);
  const open = async () => {
    const endpoint = await getEndpoint(cdpPort);
    if (!endpoint) return getPlayerTarget(cdpOrigin, targetUrl, true);
    if (!client || client.closed) {
      if (!connecting) {
        connecting = connect(endpoint).then((opened) => { client = opened; return opened; })
          .catch((error) => { connecting = null; throw error; });
      }
      client = await connecting;
      connecting = null;
    }
    const target = await locate(client.send, targetUrl);
    await client.send('Target.activateTarget', { targetId: target.targetId });
    return { ...target, playerUrl: targetUrl, cdp: client, cdpWebSocketUrl: endpoint };
  };
  open.close = () => { client?.close(); client = null; connecting = null; };
  return open;
}

async function getPlayerTarget(cdpOrigin, targetUrl, endpointAlreadyChecked = false) {
  const endpoint = endpointAlreadyChecked ? null : await activePortEndpoint(new URL(cdpOrigin).port);
  if (endpoint) return getBrowserTarget(endpoint, null, targetUrl);
  const list = await fetch(`${cdpOrigin}/json/list`);
  if (!list.ok) throw new Error('Could not inspect the active browser profile.');
  const pages = await list.json();
  if (!Array.isArray(pages)) throw new Error('Unexpected browser target list.');
  const playerOrigin = new URL(targetUrl).origin;
  const isPlayerPage = (page) => {
    if (page?.type !== 'page' || typeof page.url !== 'string') return false;
    try {
      const url = new URL(page.url);
      return url.origin === playerOrigin && url.pathname === new URL(targetUrl).pathname;
    } catch { return false; }
  };
  // Migaku's welcome/player loader owns the file input used by the injection.
  // Prefer that existing tab; only recycle a playback page when no loader exists.
  const target = pages.find((page) => isPlayerPage(page) && !new URL(page.url).searchParams.has('videoId'))
    || pages.find((page) => isPlayerPage(page));
  if (target) {
    if (typeof target.id !== 'string' || !target.id) throw new Error('Unexpected Migaku browser target.');
    const activated = await fetch(`${cdpOrigin}/json/activate/${encodeURIComponent(target.id)}`);
    if (!activated.ok) throw new Error('Could not activate the Migaku player tab.');
  } else {
    const created = await fetch(`${cdpOrigin}/json/new?${encodeURIComponent(targetUrl)}`, { method: 'PUT' });
    if (!created.ok) throw new Error('Could not open Migaku in the active browser profile.');
    return validatePlayerTarget(await created.json(), targetUrl, cdpOrigin);
  }
  return validatePlayerTarget(target, targetUrl, cdpOrigin);
}

function validatePlayerTarget(target, targetUrl, cdpOrigin) {
  if (!target || typeof target.url !== 'string' || typeof target.webSocketDebuggerUrl !== 'string') {
    throw new Error('Unexpected browser target; Migaku page was not contacted.');
  }
  const actualPage = new URL(target.url);
  const expectedPage = new URL(targetUrl);
  if (actualPage.origin !== expectedPage.origin || actualPage.pathname !== expectedPage.pathname) {
    throw new Error('Unexpected browser target; Migaku page was not contacted.');
  }
  const socketUrl = new URL(target.webSocketDebuggerUrl);
  if (socketUrl.protocol !== 'ws:' || socketUrl.hostname !== new URL(cdpOrigin).hostname || socketUrl.port !== new URL(cdpOrigin).port || !socketUrl.pathname.startsWith('/devtools/page/')) {
    throw new Error('Unexpected browser debugging endpoint.');
  }
  return target;
}

async function evaluateInPlayer(target, payload) {
  const playerUrl = target.playerUrl || `${new URL(target.url).origin}${MIGAKU_PLAYER_PATH}`;
  if (target.cdp) {
    const { cdp, sessionId } = target;
    try {
      if (new URL(target.url).searchParams.has('videoId')) {
        await cdp.send('Page.enable', {}, sessionId);
        const loaded = new Promise((resolve, reject) => {
          const timer = setTimeout(() => { off(); reject(new Error('Migaku player loader timed out.')); }, 10_000);
          const off = cdp.onEvent((message) => {
            if (message.method === 'Page.loadEventFired' && message.sessionId === sessionId) { clearTimeout(timer); off(); resolve(); }
          });
        });
        const navigation = await cdp.send('Page.navigate', { url: playerUrl }, sessionId);
        if (navigation?.errorText) throw new Error('Migaku player loader could not be opened.');
        await loaded;
      }
      const expression = `(${migakuInjection.toString()})(${JSON.stringify(payload)})`;
      const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true }, sessionId);
      if (result.exceptionDetails) {
        const detail = result.exceptionDetails.exception?.description || result.exceptionDetails.text;
        throw new Error(safeErrorSummary(detail || 'Migaku player script failed.'));
      }
      const value = result.result?.value;
      if (!value?.ok) throw new Error(safeErrorSummary(value?.error || 'Migaku Local Player rejected the stream.'));
      return value;
    } finally {
      // Keep the approved browser-level CDP socket open. Closing it may cause
      // the browser to request approval again on the next handoff.
      await cdp.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
  }
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Migaku CDP connection timed out.')), 5000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Could not connect to the dedicated Migaku profile.')); }, { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    let message;
    try { message = JSON.parse(String(event.data)); } catch { return; }
    const item = pending.get(message.id);
    if (!item) return;
    pending.delete(message.id);
    clearTimeout(item.timer);
    if (message.error) item.reject(new Error(cdpCommandError(item.method, message.error)));
    else item.resolve(message.result);
  });
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Migaku player response timed out.')); }, 45_000);
    pending.set(id, { resolve, reject, timer, method });
    socket.send(JSON.stringify({ id, method, params }));
  });
  try {
    if (new URL(target.url).searchParams.has('videoId')) {
      await send('Page.enable', {});
      const loaded = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.removeEventListener('message', onMessage);
          reject(new Error('Migaku player loader timed out.'));
        }, 10_000);
        const onMessage = (event) => {
          let message;
          try { message = JSON.parse(String(event.data)); } catch { return; }
          if (message.method !== 'Page.loadEventFired') return;
          clearTimeout(timer);
          socket.removeEventListener('message', onMessage);
          resolve();
        };
        socket.addEventListener('message', onMessage);
      });
      const navigation = await send('Page.navigate', { url: playerUrl });
      if (navigation?.errorText) throw new Error('Migaku player loader could not be opened.');
      await loaded;
    }
    const expression = `(${migakuInjection.toString()})(${JSON.stringify(payload)})`;
    const result = await send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true,
    });
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description || result.exceptionDetails.text;
      throw new Error(safeErrorSummary(detail || 'Migaku player script failed.'));
    }
    const value = result.result?.value;
    if (!value?.ok) throw new Error(safeErrorSummary(value?.error || 'Migaku Local Player rejected the stream.'));
    return value;
  } finally {
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error('CDP session closed.')); }
    pending.clear();
    socket.close();
  }
}

export function createMigakuCdpHost({
  cdpHost = HOST,
  cdpPort = DEFAULT_CDP_PORT,
  host = HOST,
  port = PORT,
  extensionId,
  migakuExtensionId,
  pairingToken,
  activePortFile,
  openTarget,
  evaluate = evaluateInPlayer,
} = {}) {
  const config = { extensionId, migakuExtensionId, pairingToken, cdpPort, activePortFile };
  if (!validateHostConfig(config)) throw new Error('Local host configuration is incomplete. Run setup.ps1 again.');
  const targetOpener = openTarget || createPersistentCdpTargetOpener({ cdpHost, cdpPort, activePortFile, migakuExtensionId });
  let handoffBusy = false;
  const server = createServer(async (request, response) => {
    if (!isLoopbackRequest(request, host, server.address()?.port || port)) return response.writeHead(403).end();
    const origin = request.headers.origin;
    if (request.method === 'GET' && request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        .end(JSON.stringify({ ok: true, cdpPort }));
      return;
    }
    if (!validateOrigin(origin, extensionId)) return response.writeHead(403).end();
    if (request.method === 'OPTIONS' && request.url === '/handoff') return jsonResponse(response, 204, {}, origin);
    if (request.method !== 'POST' || request.url !== '/handoff') return jsonResponse(response, 404, { ok: false, error: 'Not found.' }, origin);
    if (request.headers['x-companion-id'] !== extensionId
        || !validatePairingToken(request.headers['x-bridge-token'], pairingToken)) {
      return jsonResponse(response, 403, { ok: false, error: 'Local extension pairing failed.' }, origin);
    }
    if (handoffBusy) return jsonResponse(response, 409, { ok: false, busy: true, error: 'Migaku is handling another stream. Retry shortly.' }, origin);
    handoffBusy = true;
    try {
      const payload = normalizeHandoffPayload(await readJson(request));
      const target = await targetOpener();
      const result = await evaluate(target, payload);
      // Focus the Migaku tab only after its real stream has reached playback.
      if (target?.cdp && target?.targetId) await target.cdp.send('Target.activateTarget', { targetId: target.targetId });
      const sentSubtitleCount = Number.isInteger(result?.subtitleFileCount) ? result.subtitleFileCount : undefined;
      const unmatchedSubtitleCount = Number.isInteger(result?.unmatchedSubtitleCount) ? result.unmatchedSubtitleCount : undefined;
      const subtitleCueTrackCount = Array.isArray(result?.trackSummary)
        ? result.trackSummary.filter((track) => Number.isInteger(track?.cueCount) && track.cueCount > 0).length : undefined;
      jsonResponse(response, 200, { ok: true, sentSubtitleCount, subtitleCueTrackCount, unmatchedSubtitleCount }, origin);
    } catch (error) {
      jsonResponse(response, 400, { ok: false, error: safeErrorSummary(error?.message || 'Migaku handoff failed.') }, origin);
    } finally {
      handoffBusy = false;
    }
  });
  server.on('close', () => targetOpener.close?.());
  return server.listen(port, host);
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] || '')) {
  const appData = process.env.LOCALAPPDATA;
  const configPath = appData && resolve(appData, 'StremioMigakuLocalPlayerBridge', 'config.json');
  if (!configPath) {
    process.stderr.write('Local host configuration is missing. Run setup.ps1 first.\n');
    process.exitCode = 1;
  } else {
    readFile(configPath, 'utf8').then((text) => {
      const config = JSON.parse(text);
      const server = createMigakuCdpHost(config);
      server.on('listening', () => process.stdout.write('Migaku Local Player loopback host is ready.\n'));
      server.on('error', () => { process.stderr.write('Migaku Local Player host could not start. Check setup and close any duplicate host.\n'); process.exitCode = 1; });
    }).catch(() => {
      process.stderr.write('Local host configuration is invalid. Run setup.ps1 again.\n');
      process.exitCode = 1;
    });
  }
}
