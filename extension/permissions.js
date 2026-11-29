const MAX_REQUESTED_ORIGINS = 4;

export function validateSubtitlePermissionOrigins(origins) {
  if (!Array.isArray(origins) || origins.length < 1 || origins.length > MAX_REQUESTED_ORIGINS) return null;
  const normalized = [];
  for (const pattern of origins) {
    if (typeof pattern !== 'string' || !pattern.endsWith('/*')) return null;
    let parsed;
    try { parsed = new URL(pattern.slice(0, -1)); } catch { return null; }
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.hostname.includes('*')
        || parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash
        || pattern !== `${parsed.origin}/*`) return null;
    normalized.push(`${parsed.origin}/*`);
  }
  return [...new Set(normalized)];
}

export function parsePermissionApprovalRequest(search) {
  const params = new URLSearchParams(search);
  const tabId = Number(params.get('tabId'));
  const route = params.get('route') || '';
  let origins;
  try { origins = JSON.parse(params.get('origins') || 'null'); } catch { return null; }
  const validatedOrigins = validateSubtitlePermissionOrigins(origins);
  if (!Number.isInteger(tabId) || tabId < 0 || !route.startsWith('#/player/') || !validatedOrigins) return null;
  return { tabId, route, manual: params.get('manual') === '1', origins: validatedOrigins };
}

export function requestSubtitlePermission(chromeApi, origins, sendResponse) {
  const validatedOrigins = validateSubtitlePermissionOrigins(origins);
  if (!validatedOrigins) {
    sendResponse({ granted: false, error: 'Invalid subtitle host permission request.' });
    return false;
  }

  // Call immediately in the message listener's user-gesture turn.
  try {
    chromeApi.permissions.request({ origins: validatedOrigins }).then(
      (granted) => sendResponse({ granted: Boolean(granted) }),
      () => sendResponse({ granted: false }),
    );
  } catch {
    sendResponse({ granted: false });
  }
  return true;
}
