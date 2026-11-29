const form = document.getElementById('pairingForm');
const input = document.getElementById('pairingToken');
const status = document.getElementById('pairingStatus');
const clearButton = document.getElementById('clearPairing');
const validToken = (value) => /^[A-Za-z0-9_-]{40,64}$/.test(value);

function setStatus(message, tone = '') {
  status.textContent = message;
  if (tone) status.dataset.tone = tone;
  else delete status.dataset.tone;
}

async function refreshStatus() {
  const { pairingToken = '' } = await chrome.storage.local.get('pairingToken');
  const saved = validToken(pairingToken);
  clearButton.disabled = !saved;
  setStatus(saved ? 'Pairing saved in this browser.' : 'No token is saved.', saved ? 'success' : '');
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const token = input.value.trim();
  if (!validToken(token)) {
    setStatus('Paste the token from setup.ps1. It must contain 40–64 letters, numbers, underscores or hyphens.', 'error');
    input.focus();
    return;
  }
  try {
    await chrome.storage.local.set({ pairingToken: token });
    input.value = '';
    clearButton.disabled = false;
    setStatus('Pairing saved in this browser.', 'success');
  } catch {
    setStatus('Could not save pairing in this browser. Retry from extension Options.', 'error');
  }
});

clearButton.addEventListener('click', async () => {
  try {
    await chrome.storage.local.remove('pairingToken');
    input.value = '';
    clearButton.disabled = true;
    setStatus('Pairing token removed.', 'success');
  } catch {
    setStatus('Could not remove the pairing token. Retry.', 'error');
  }
});

void refreshStatus();
