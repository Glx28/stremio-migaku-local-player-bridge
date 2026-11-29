import { parsePermissionApprovalRequest, requestSubtitlePermission } from './permissions.js';

const request = parsePermissionApprovalRequest(location.search);
const hosts = document.getElementById('hosts');
const button = document.getElementById('approve');
const status = document.getElementById('status');

if (!request) {
  button.disabled = true;
  status.textContent = 'This approval link is invalid. Return to Stremio and retry the stream.';
} else {
  button.disabled = false;
  for (const origin of request.origins) {
    const item = document.createElement('li');
    item.textContent = new URL(origin.replace(/\/\*$/, '/')).host;
    hosts.append(item);
  }
  button.addEventListener('click', () => {
    button.disabled = true;
    button.textContent = 'Requesting browser permission…';
    requestSubtitlePermission(chrome, request.origins, async (result) => {
      if (!result.granted) {
        status.textContent = 'Permission was not granted. You can retry or return to Stremio.';
        button.disabled = false;
        button.textContent = 'Retry subtitle permission';
        return;
      }
      status.textContent = 'Permission granted. Returning to the selected Stremio stream…';
      try {
        await chrome.tabs.sendMessage(request.tabId, {
          type: 'subtitle-permission-result',
          route: request.route,
          manual: request.manual,
          granted: true,
          origins: request.origins,
        });
      } catch {
        status.textContent = 'Permission is saved. Return to Stremio and retry this stream.';
      }
    });
  });
}
