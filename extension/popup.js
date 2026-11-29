import { DEFAULT_LEARNING_PREFERENCES, displaySubtitleLanguage, extractSelectedPlayback, formatDiagnostic, inspectStremioPage, normalizeLearningPreferences, normalizeSubtitle, readBoundedResponseText, safeErrorSummary, subtitlePermissionPattern, validateInvocation } from './bridge.js';

const $ = (id) => document.getElementById(id);
let payload;
let sourceState;
let activeTab;
let choices = [];
let preferences = DEFAULT_LEARNING_PREFERENCES;
const showStatus = (message, tone = 'info') => {
  $('status').textContent = message;
  $('status').className = `status status--${tone}`;
};
const evaluate = async (tabId, func) => {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId }, world: 'MAIN', func,
  });
  return result?.result;
};

async function loadPreferences() {
  preferences = normalizeLearningPreferences(await chrome.storage.local.get(DEFAULT_LEARNING_PREFERENCES));
  $('learningMode').value = preferences.learningMode;
  $('targetLanguage').value = preferences.targetLanguage;
  $('translationLanguage').value = preferences.translationLanguage;
}

async function savePreferences() {
  preferences = normalizeLearningPreferences({
    learningMode: $('learningMode').value,
    targetLanguage: $('targetLanguage').value,
    translationLanguage: $('translationLanguage').value,
  });
  await chrome.storage.local.set(preferences);
  $('preferencesSaved').textContent = `Saved · ${preferences.learningMode} · ${preferences.targetLanguage} + ${preferences.translationLanguage}`;
  if (sourceState) {
    payload = extractSelectedPlayback({ ...sourceState, selectedSubtitleId: $('tracks').value }, preferences);
    if (payload.selectedSubtitle) $('tracks').value = payload.selectedSubtitle.id;
  }
}

for (const id of ['learningMode', 'targetLanguage', 'translationLanguage']) {
  $(id).addEventListener('change', () => { void savePreferences(); });
}

async function initialize() {
  await loadPreferences();
  showStatus('Looking for the active Stremio stream…', 'working');
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const invocationError = validateInvocation(activeTab);
  if (invocationError) return showStatus(invocationError, 'error');
  try {
    const state = await evaluate(activeTab.id, inspectStremioPage);
    if (state?.error) return showStatus(`${state.error} (${formatDiagnostic(state.diagnostic)})`, 'error');
    sourceState = state;
    payload = extractSelectedPlayback(state, preferences);
    sourceState = state;
    payload = extractSelectedPlayback(state, preferences);
    if (payload.error) return showStatus(`${payload.error} (${formatDiagnostic(state.diagnostic)})`, 'error');
    choices = payload.subtitleChoices;
    for (const choice of choices) {
      const option = document.createElement('option');
      option.value = choice.id;
      option.textContent = `${displaySubtitleLanguage(choice.language)} · ${choice.label}`;
      $('tracks').append(option);
    }
    $('tracks').value = payload.selectedSubtitle.id;
    $('check').disabled = false;
    $('open').disabled = false;
    $('title').textContent = payload.title;
    $('host').textContent = new URL(payload.streamUrl).host;
    $('details').hidden = false;
    showStatus('Choose a subtitle file, then check its cues.', 'info');
    if (preferences.learningMode === 'disabled') {
      $('open').disabled = true;
      return showStatus('Learning mode is disabled. Enable it above to hand off this stream.', 'info');
    }
    const subtitlePermissions = [payload.selectedSubtitle, payload.secondarySubtitle].filter(Boolean)
      .map((track) => subtitlePermissionPattern(track.url)).filter(Boolean);
    if (preferences.learningMode === 'automatic' && subtitlePermissions.length
      && await chrome.permissions.contains({ origins: subtitlePermissions })) {
      $('open').click();
    }
  } catch (error) {
    const type = ['Error', 'TypeError', 'SyntaxError', 'NotAllowedError'].includes(error?.name) ? error.name : 'UnknownError';
    const detail = safeErrorSummary(error?.message);
    showStatus(`Could not read Stremio playback (${type})${detail ? `: ${detail}` : ''}. Check the stream page, then retry.`, 'error');
  }
}

async function loadSelectedSubtitle() {
  if ($('check').disabled) return;
  const selected = choices.find((track) => track.id === $('tracks').value);
  if (!selected) return showStatus('Choose an available subtitle file.', 'error');
  $('check').disabled = true;
  $('check').textContent = 'Checking subtitle…';
  $('tracks').disabled = true;
  $('open').disabled = true;
  payload.subtitle = null;
  payload.selectedSubtitle = null;
  showStatus('Checking selected subtitle file…', 'working');
  try {
    const subtitle = await fetchSelectedSubtitle(selected);
    payload.selectedSubtitle = selected;
    payload.subtitle = subtitle;
    $('language').textContent = `${displaySubtitleLanguage(selected.language)} · ${subtitle.format.toUpperCase()}`;
    $('cues').textContent = String(subtitle.cueCount);
    $('preview').textContent = subtitle.preview;
    showStatus(`Ready · ${subtitle.cueCount} subtitle cues.`, 'ready');
    $('open').disabled = false;
  } catch {
    showStatus('Could not read that subtitle file. Choose another track or retry.', 'error');
  } finally {
    $('check').disabled = false;
    $('check').textContent = 'Check subtitle & preview';
    $('tracks').disabled = false;
    $('open').disabled = false;
  }
}

async function fetchSelectedSubtitle(selected) {
  const originPattern = subtitlePermissionPattern(selected.url);
  if (!originPattern) throw new Error('Invalid subtitle URL.');
  const permissionGranted = await chrome.permissions.contains({ origins: [originPattern] })
    || await chrome.permissions.request({ origins: [originPattern] });
  if (!permissionGranted) throw new Error('Allow access to this subtitle host, then retry.');
  const response = await fetch(selected.url, { credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(20_000) });
  return normalizeSubtitle(await readBoundedResponseText(response), selected.url);
}

$('tracks').addEventListener('change', () => {
  const selected = choices.find((track) => track.id === $('tracks').value);
  payload = extractSelectedPlayback({ ...sourceState, selectedSubtitleId: $('tracks').value }, preferences);
  payload.subtitle = null;
  payload.selectedSubtitle = selected || null;
  $('cues').textContent = '—';
  $('language').textContent = 'Check this subtitle to see its language and format';
  $('preview').textContent = '';
  $('open').disabled = !selected;
  $('open').textContent = 'Open in Migaku';
  showStatus('Selected subtitle ready. Open directly or preview it first.', 'info');
});
$('check').addEventListener('click', loadSelectedSubtitle);

$('open').addEventListener('click', async () => {
  if (!payload?.selectedSubtitle || $('open').disabled) return;
  if (preferences.learningMode === 'disabled') return showStatus('Enable learning mode above to hand off this stream.', 'info');
  $('open').disabled = true;
  $('open').textContent = 'Opening Migaku…';
  $('tracks').disabled = true;
  $('check').disabled = true;
  showStatus('Opening the stream in Migaku Local Player…', 'working');
  try {
    if (!payload.subtitle) {
      showStatus('Loading the selected Stremio subtitle…', 'working');
      payload.subtitle = await fetchSelectedSubtitle(payload.selectedSubtitle);
    }
    const subtitleBaseName = payload.filename || payload.title;
    const subtitles = [{ text: payload.subtitle.text, format: payload.subtitle.format,
      language: payload.selectedSubtitle.language,
      name: `${subtitleBaseName}.${payload.selectedSubtitle.language}.${payload.subtitle.format}` }];
    if (payload.secondarySubtitle) {
      try {
        const secondary = await fetchSelectedSubtitle(payload.secondarySubtitle);
        subtitles.push({ text: secondary.text, format: secondary.format,
          language: payload.secondarySubtitle.language,
          name: `${subtitleBaseName}.${payload.secondarySubtitle.language}.${secondary.format}` });
      } catch { /* A missing secondary track must not block the primary handoff. */ }
    }
    const { pairingToken = '' } = await chrome.storage.local.get('pairingToken');
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(pairingToken)) {
      throw new Error('Pair the extension with the local host in extension Options first.');
    }
    const response = await fetch('http://127.0.0.1:3210/handoff', {
      method: 'POST', credentials: 'omit', redirect: 'error',
      signal: AbortSignal.timeout(60_000),
      headers: { 'Content-Type': 'application/json', 'X-Companion-Id': chrome.runtime.id, 'X-Bridge-Token': pairingToken },
      body: JSON.stringify({
        title: payload.title,
        filename: payload.filename,
        streamUrl: payload.streamUrl,
        subtitleText: payload.subtitle.text,
        subtitleFormat: payload.subtitle.format,
        subtitleName: `${subtitleBaseName}.${payload.subtitle.format}`,
        subtitles,
        requiresHeaders: payload.requiresHeaders,
      }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || 'Local Migaku bridge unavailable.');
    showStatus(result.subtitleCueTrackCount > 0
      ? 'Migaku is playing the stream with subtitle cues loaded.'
      : 'Migaku is playing the stream; subtitle cues were not confirmed.', result.subtitleCueTrackCount > 0 ? 'success' : 'error');
    $('open').textContent = 'Opened in Migaku';
  } catch (error) {
    const type = ['Error', 'TypeError', 'SyntaxError', 'NotAllowedError'].includes(error?.name) ? error.name : 'UnknownError';
    const detail = safeErrorSummary(error?.message);
    showStatus(`Migaku handoff failed (${type})${detail ? `: ${detail}` : ''}.`, 'error');
    $('open').disabled = false;
    $('open').textContent = 'Retry in Migaku';
    $('tracks').disabled = false;
    $('check').disabled = false;
  }
});

initialize();
