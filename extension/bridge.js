import { compile } from './vendor/ass-compiler/ass-compiler.js';
import subsrt from './vendor/subsrt-ts/dist/subsrt.js';

export const STREMIO_ORIGIN = 'https://web.stremio.com';
export const MIGAKU_PLAYER_PATH = '/pages/player/index.html';
export const DEFAULT_LEARNING_PREFERENCES = Object.freeze({
  learningMode: 'automatic', targetLanguage: 'ja', translationLanguage: 'en',
});

export function normalizeLearningPreferences(value = {}) {
  const validLanguage = (language, fallback) => {
    const candidate = String(language || '').trim();
    return /^(?:[a-z]{2,3})(?:-[A-Za-z0-9]{2,8})?$/.test(candidate) ? candidate : fallback;
  };
  const mode = ['automatic', 'manual', 'disabled'].includes(value.learningMode)
    ? value.learningMode : DEFAULT_LEARNING_PREFERENCES.learningMode;
  const targetLanguage = validLanguage(value.targetLanguage, DEFAULT_LEARNING_PREFERENCES.targetLanguage);
  const translationLanguage = value.translationLanguage === 'none'
    ? 'none' : validLanguage(value.translationLanguage, DEFAULT_LEARNING_PREFERENCES.translationLanguage);
  return { learningMode: mode, targetLanguage, translationLanguage };
}

export function validateInvocation(tab) {
  try {
    const url = new URL(tab?.url || '');
    return url.origin === STREMIO_ORIGIN ? null : 'Open the playing item in Stremio Web first.';
  } catch {
    return 'Open the playing item in Stremio Web first.';
  }
}

export function subtitlePermissionPattern(trackUrl) {
  try {
    const url = new URL(trackUrl);
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) return null;
    return `${url.origin}/*`;
  } catch {
    return null;
  }
}

export function subtitleAddressSpace(trackUrl) {
  let host;
  try { host = new URL(trackUrl).hostname.toLowerCase().replace(/^\[|\]$/g, ''); } catch { return null; }
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host)) return 'loopback';
  if (host.endsWith('.local') || host === '::' || /^(?:fc|fd|fe[89ab])/.test(host)) return 'local';
  const octets = host.split('.').map(Number);
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  const [first, second] = octets;
  if (first === 10 || (first === 172 && second >= 16 && second <= 31)
      || (first === 192 && second === 168) || (first === 169 && second === 254)) return 'local';
  return null;
}

export function isReadableSubtitleCandidate(item) {
  if (!item || typeof item.id !== 'string') return false;
  const label = `${item.label || ''} ${item.lang || ''}`;
  if (/(?:unknown\s+error|cannot\s+read|error\s+occurred|subtitle\s+unavailable)/i.test(label)) return false;
  try {
    const url = new URL(item.fallbackUrl || item.url);
    if (!['https:', 'http:'].includes(url.protocol)) return false;
    // Individual HLS fragments are not complete subtitle files.
    if (/\.(?:ts|m4s|mp4|aac|vtt\.part)(?:$|\?)/i.test(url.pathname + url.search)) return false;
    return true;
  } catch {
    return false;
  }
}

export function displaySubtitleLanguage(value) {
  const language = String(value || '').trim();
  if (!language || /^und$/i.test(language)) return 'Unknown language';
  const aliases = { jpn: 'ja', eng: 'en', fra: 'fr', fre: 'fr', zho: 'zh', chi: 'zh', deu: 'de', ger: 'de', spa: 'es', ita: 'it', kor: 'ko', rus: 'ru', por: 'pt' };
  const [primary, ...rest] = language.split('-');
  const normalized = [aliases[primary.toLowerCase()] || primary, ...rest].join('-');
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(normalized) || language; }
  catch { return language; }
}

function normalizedSubtitleLanguage(value) {
  const token = String(value || '').trim().toLowerCase().replaceAll('_', '-');
  const [rawBase, ...parts] = token.split('-');
  const aliases = {
    english: 'en', eng: 'en', en: 'en',
    japanese: 'ja', jpn: 'ja', ja: 'ja',
    chinese: 'zh', zho: 'zh', chi: 'zh', cmn: 'zh', zh: 'zh',
    korean: 'ko', kor: 'ko', ko: 'ko',
    french: 'fr', fra: 'fr', fre: 'fr', fr: 'fr',
    german: 'de', deu: 'de', ger: 'de', de: 'de',
    spanish: 'es', spa: 'es', es: 'es',
  };
  const base = aliases[token] || aliases[rawBase] || rawBase || 'und';
  if (base !== 'zh') return base;
  const script = parts.find((part) => /^(hans|hant)$/i.test(part));
  if (script) return `zh-${script.toLowerCase() === 'hans' ? 'Hans' : 'Hant'}`;
  const region = parts.find((part) => /^[a-z]{2}$|^\d{3}$/i.test(part));
  if (region && /^(tw|hk|mo)$/i.test(region)) return 'zh-Hant';
  if (region && /^(cn|sg)$/i.test(region)) return 'zh-Hans';
  return 'zh';
}

export async function readBoundedResponseText(response, maxBytes = 8_000_000) {
  if (!response?.ok) throw new Error('Subtitle request failed.');
  const advertisedLength = Number(response.headers?.get('content-length'));
  if (Number.isFinite(advertisedLength) && advertisedLength > maxBytes) throw new Error('Subtitle file is too large.');
  if (!response.body?.getReader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error('Subtitle file is too large.');
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) throw new Error('Subtitle file is too large.');
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
}

export function extractSelectedPlayback(state, preferenceInput = DEFAULT_LEARNING_PREFERENCES) {
  const stream = state?.selected?.stream;
  const streamUrl = stream?.url;
  if (!stream || typeof streamUrl !== 'string') return { error: 'No selected Stremio stream found.' };
  let parsed;
  try { parsed = new URL(streamUrl); } catch { return { error: 'The selected stream URL is invalid.' }; }
  if (!['https:', 'http:'].includes(parsed.protocol)) return { error: 'Migaku handoff supports HTTP(S) streams only.' };
  if (state.requiresHeaders === true) return { error: 'This stream needs request headers; handoff stopped safely.' };

  const tracks = [...(state.streamSubtitles || stream.subtitles || []), ...(state.extraSubtitlesTracks || [])];
  const seenSources = new Set();
  const subtitleChoices = tracks.flatMap((item) => {
    if (!isReadableSubtitleCandidate(item)) return [];
    const url = item.fallbackUrl || item.url;
    let sourceKey;
    try { sourceKey = new URL(url).href; } catch { return []; }
    if (seenSources.has(sourceKey)) return [];
    seenSources.add(sourceKey);
    return [{ id: item.id, label: String(item.label || item.lang || 'Subtitle'), language: String(item.lang || 'und'), url }];
  });
  if (!subtitleChoices.length) return { error: 'The selected stream exposes no readable HTTP(S) subtitle files.' };
  const preferences = normalizeLearningPreferences(preferenceInput);
  const selectedId = state.selectedSubtitleId;
  const languageOf = (track) => normalizedSubtitleLanguage(track.language || track.label);
  const matchesPreference = (track, preference) => {
    if (!preference || preference === 'none') return false;
    const language = languageOf(track);
    const wanted = normalizedSubtitleLanguage(preference);
    return language === wanted || (wanted.startsWith('zh-') && language === 'zh');
  };
  const primaryMatches = subtitleChoices.filter((item) => matchesPreference(item, preferences.targetLanguage));
  const requestedPrimary = primaryMatches.find((item) => item.id === state.selectedSubtitleId) || primaryMatches[0];
  const selectedByUser = subtitleChoices.find((item) => item.id === selectedId);
  let selectedTrack = requestedPrimary
    || (selectedByUser && languageOf(selectedByUser) !== normalizedSubtitleLanguage(preferences.translationLanguage)
      ? selectedByUser : null)
    || subtitleChoices.find((item) => languageOf(item) !== normalizedSubtitleLanguage(preferences.translationLanguage))
    || selectedByUser || subtitleChoices[0];
  const translationTrack = preferences.translationLanguage === 'none' ? null
    : subtitleChoices.find((item) => matchesPreference(item, preferences.translationLanguage)
      && item.id !== selectedTrack.id && item.url !== selectedTrack.url);
  return {
    title: String(state.title || documentTitleFallback(state) || 'Stremio video').slice(0, 200),
    filename: String(state.streamFilename || stream.behaviorHints?.filename || stream.filename || '').slice(0, 200),
    streamUrl,
    selectedSubtitle: {
      ...selectedTrack,
      kind: 'external',
    },
    secondarySubtitle: translationTrack ? { ...translationTrack, kind: 'external' } : null,
    subtitleChoices,
    missingTargetLanguage: !requestedPrimary,
    missingTranslationLanguage: preferences.translationLanguage !== 'none' && !translationTrack,
    preferences,
    requiresHeaders: false,
  };
}

function documentTitleFallback(state) { return state.documentTitle || ''; }

export function normalizeSubtitle(text, filename = '') {
  if (typeof text !== 'string' || text.length === 0 || text.length > 8_000_000) throw new Error('Subtitle is empty or too large.');
  let body = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const extensionFormat = /\.ass(?:$|\?)/i.test(filename) ? 'ass' : /\.ssa(?:$|\?)/i.test(filename) ? 'ssa' : '';
  const detectedFormat = extensionFormat || subsrt.detect(body);
  if (detectedFormat === 'ass' || detectedFormat === 'ssa') {
    const compiled = compile(body);
    const captions = compiled.dialogues.map((dialog) => {
      let captionText = '';
      for (const slice of dialog.slices || []) {
        for (const fragment of slice.fragments || []) {
          let fragmentText = String(fragment.text || '').replace(/\{\\[^}]*\}/g, '');
          if (/^\s*m\s+\d+\s+\d+\s+/.test(fragmentText)) continue;
          captionText += fragmentText;
        }
      }
      captionText = captionText.replace(/\\[Nn]/g, '\n').replace(/\{[^}]*\}/g, '')
        .split('\n').map((line) => line.trim()).filter(Boolean).join('\n').trim();
      return { start: Math.round(dialog.start * 1000), end: Math.round(dialog.end * 1000), text: captionText };
    }).filter((caption) => caption.text && caption.end > caption.start);
    if (!captions.length) throw new Error('ASS/SSA subtitle contains no readable dialogue cues.');
    body = subsrt.build(captions, { format: 'srt', eol: '\n' });
  }
  const vtt = /\.vtt(?:$|\?)/i.test(filename) || /^\s*WEBVTT\b/m.test(body);
  if (vtt) {
    if (!/^\s*WEBVTT\b/m.test(body)) throw new Error('Invalid WebVTT subtitle.');
    body = body.trim();
  } else {
    if (!/\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}/.test(body)) throw new Error('Migaku handoff needs an SRT or WebVTT subtitle file.');
  }
  const cueCount = (body.match(/\d{2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[,.]\d{3}/g) || []).length;
  if (!cueCount) throw new Error('No subtitle cues found.');
  const firstCue = body.split(/\n\s*\n/).find((block) => /-->/.test(block)) || '';
  const preview = firstCue.split('\n').filter((line) => line && !/^\d+$/.test(line) && !line.includes('-->')).join(' ').slice(0, 180);
  return { format: vtt ? 'vtt' : 'srt', text: body, cueCount, preview };
}

export function rootFiberFromContainer(container) {
  if (!container || typeof container !== 'object') return null;
  const candidate = container.current || container;
  return candidate && typeof candidate === 'object' && ('memoizedProps' in candidate || 'child' in candidate) ? candidate : null;
}

export function formatDiagnostic(diagnostic = {}) {
  const keys = ['reactRoots', 'rootFiberFound', 'fibersVisited', 'streamProps', 'subtitleProps', 'videoElements'];
  const counts = keys.map((key) => `${key}=${String(diagnostic[key] ?? 0)}`).join(' ');
  const props = Array.isArray(diagnostic.subtitleKeyNames) ? diagnostic.subtitleKeyNames.join(',') : '';
  return props ? `${counts} keys=[${props}]` : counts;
}

export function safeErrorSummary(error) {
  return String(error || '')
    .replace(/(?:https?|chrome-extension):\/\/[^\s"'<>]+/gi, '[url]')
    .replace(/\b[A-Za-z0-9_-]{48,}\b/g, '[redacted]')
    .replace(/[\r\n\t]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .slice(0, 160);
}

export function formatMigakuLoadDiagnostic(state = {}) {
  const keys = ['inputEvents', 'changeEvents', 'fileCount', 'videoCount', 'namedVideoCount', 'metadataEvents', 'blobMetadataEvents'];
  return keys.map((key) => `${key}=${Number.isFinite(state[key]) ? Math.max(0, Math.trunc(state[key])) : 0}`).join(' ');
}

// Used by the dedicated local CDP helper after an explicit toolbar click.
export async function migakuInjection(data) {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const loadTrace = { inputEvents: 0, changeEvents: 0, metadataEvents: 0, namedVideoCount: 0, blobMetadataEvents: 0 };
  let unmatchedSubtitleCount;
  let subtitleEventSummary;
  const onMigakuBridgeEvent = (event) => {
    const detail = event?.detail;
    if (detail?.msgKey === 'added-local-player-subs' && Array.isArray(detail.payload)) {
      unmatchedSubtitleCount = detail.payload.length;
      subtitleEventSummary = detail.payload.slice(0, 2).map((item) => ({
        kind: item instanceof File ? 'file' : typeof item,
        name: typeof item?.name === 'string' ? item.name.slice(0, 160) : '',
        keys: item && typeof item === 'object' ? Object.keys(item).filter((key) => /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(key)).slice(0, 20) : [],
        language: typeof item?.language === 'string' ? item.language.slice(0, 20) : '',
        matched: typeof item?.matched === 'boolean' ? item.matched : null,
      }));
    }
  };
  const loaderDeadline = Date.now() + 15_000;
  let videoInput;
  while (Date.now() < loaderDeadline) {
    videoInput = [...document.querySelectorAll('input[type=file]')]
      .find((input) => /\.mp4|\.webm|video/i.test(input.accept));
    if (videoInput) break;
    await wait(100);
  }
  if (!videoInput) return { ok: false, error: 'Migaku Local Player video loader was not found.' };
  const countInputEvent = (event) => {
    if (event.target !== videoInput) return;
    if (event.type === 'input') loadTrace.inputEvents += 1;
    if (event.type === 'change') loadTrace.changeEvents += 1;
  };
  videoInput.addEventListener('input', countInputEvent, true);
  videoInput.addEventListener('change', countInputEvent, true);
  const bootstrapWebmBase64 = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAASHEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggEfTbuMU6uEHFO7a1OsggRx7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjAuMTYuMTAwV0GNTGF2ZjYwLjE2LjEwMESJiECTiAAAAAAAFlSua8KuAQAAAAAAADnXgQFzxYgIK8R0/xJu4JyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAT3kNXgirCCAUC6gbSagQISVMNn/HNzoGPAgGfImkWjh0VOQ09ERVJEh41MYXZmNjAuMTYuMTAwc3PWY8CLY8WICCvEdP8SbuBnyKFFo4dFTkNPREVSRIeUTGF2YzYwLjMxLjEwMiBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjI1MDAwMDAwMAAfQ7Z1QsvngQCjQImBAACA8A4AnQEqQAG0AAYHCIWFiJmEiCACAAYWBPcGgWSfa9ubJzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jzh7Jy4A/vDBoKPQgQBTALEIABgR/AAYABhv9AwAAAKqtVVqqtVVqqtVVqqtVVqqtVVqqtVVqqtVVqqtVVqqtVVqqtVVqqtVVqqtVVqqtVVqqtVVqqtVVP7mtQCj0IEApwCxCAAYEfwAGAAYb/QMAAACqrVVaqrVVaqrVVaqrVVaqrVVaqrVVaqrVVaqrVVaqrVVaqrVVaqrVVaqrVVaqrVVaqrVVaqrVVT+5rUAo9CBAPoAsQgAGBH8ABgAGG/0DAAAAqq1VWqq1VWqq1VWqq1VWqq1VWqq1VWqq1VWqq1VWqq1VWqq1VWqq1VWqq1VWqq1VWqq1VWqq1VU/ua1AKOxgQFNANEEAFgR0AAYABhv9AwX+gYGAAAJVSqlVKqVUqpVSqlVKqVUqpVSqlTA/ulXAKOcgQGhADECABgRnAAYABhv9AwL/QMAAPxo/uxnAKOZgQH0ANEBAFgRaAAYABhv9AwAAPxo/u5wQKOZgQJHANEBAFgRNAAYABhv9AwAAPxo/u+WQKOZgQKbANEBAFgRBAAYABhv9AwAAPxo/vCtoKOZgQLuANEBAFgQ3AAYABhv9AwAAPxo/vKhAKOZgQNBANEBAFgQqAAYABhv9AwAAPxo/vcIgKOZgQOVANEBAFgQfAAYABhv9AwAAPxo/vp3QKOZgQPoANEBAFgQWAAYABhv9AwAAPxo/vytEKOagQQ7ANEBAFgQQAAYABhv9AwAAPxo/v206ACjmoEEjwDRAQBYECwAGAAYb/QMAAD8aP7+pTYAHFO7a5G7j7OBALeK94EB8YIBoPCBAw==';
  const bootstrapBytes = Uint8Array.from(atob(bootstrapWebmBase64), (character) => character.charCodeAt(0));
  const dummy = new File([bootstrapBytes], 'migaku-stremio-handoff.webm', { type: 'video/webm' });
  const handoffBaseName = String(data.filename || data.title || 'Stremio stream')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.(?:mkv|mp4|webm|ogg|mp3|m4a|aac|wav|flac|opus)$/i, '')
    .slice(0, 120) || 'Stremio stream';
  const subtitleEntries = Array.isArray(data.subtitles) && data.subtitles.length
    ? data.subtitles.slice(0, 2)
    : [{ text: data.subtitleText, format: data.subtitleFormat, language: '' }];
  const subtitleFiles = subtitleEntries.map((subtitle, index) => {
    const format = subtitle.format === 'vtt' ? 'vtt' : 'srt';
    const language = String(subtitle.language || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 12);
    const suffix = language ? `.${language}` : index === 0 ? '' : '.secondary';
    const mime = format === 'vtt' ? 'text/vtt' : 'application/x-subrip';
    return new File([subtitle.text], `${handoffBaseName}${suffix}.${format}`, { type: mime });
  });
  const bootstrapVideo = new File([dummy], `${handoffBaseName}.webm`, { type: 'video/webm' });
  const bootstrapTransfer = new DataTransfer();
  bootstrapTransfer.items.add(bootstrapVideo);
  for (const subtitleFile of subtitleFiles) bootstrapTransfer.items.add(subtitleFile);
  const expectedStreamUrl = new URL(data.streamUrl, location.href).href;
  const loadDiagnostic = () => {
    const videos = [...document.querySelectorAll('video')];
    return formatMigakuLoadDiagnostic({ ...loadTrace,
      fileCount: videoInput?.files?.length ?? 0,
      videoCount: videos.length,
      namedVideoCount: videos.filter((video) => video.hasAttribute('data-mgk-video-name')).length,
    });
  };
  const streamMetadata = new Promise((resolve, reject) => {
    let hlsAttached = false;
    const timeout = setTimeout(() => finish(new Error(`Stream did not start loading in Migaku. ${loadDiagnostic()}`)), 15_000);
    const cleanup = () => {
      clearTimeout(timeout);
      document.removeEventListener('loadedmetadata', onMetadata, true);
      document.removeEventListener('error', onMediaError, true);
    };
    const finish = (error, media) => {
      cleanup();
      if (error) reject(error);
      else resolve(media);
    };
    const onMetadata = (event) => {
      const media = event.target;
      if (media?.tagName === 'VIDEO') {
        loadTrace.metadataEvents += 1;
        if (media.hasAttribute('data-mgk-video-name')) loadTrace.namedVideoCount += 1;
        if (/^blob:/i.test(media.currentSrc || media.src || '')) loadTrace.blobMetadataEvents += 1;
      }
      if (!media?.isConnected || !media.hasAttribute('data-mgk-video-name')) return;
      const source = media.currentSrc || media.src;
      if (/^blob:/i.test(source)) {
        if (hlsAttached) {
          finish(null, media);
          return;
        }
        const hls = /\.m3u8(?:$|\?)/i.test(data.streamUrl);
        const hlsJs = window.Hls && window.Hls.isSupported?.();
        if (hls && !media.canPlayType('application/vnd.apple.mpegurl') && !hlsJs) {
          finish(new Error('The browser and Migaku do not support this HLS stream.'));
          return;
        }
        // EA stores duration on its first metadata event. Suppress the
        // synthetic bootstrap event so its store receives the real duration.
        event.stopImmediatePropagation();
        if (hls && hlsJs) {
          hlsAttached = true;
          const player = new window.Hls({ enableWorker: true, lowLatencyMode: false, maxBufferLength: 90 });
          player.on(window.Hls.Events.ERROR, (_event, detail) => {
            if (detail?.fatal) finish(new Error('Migaku could not load the HLS stream through Hls.js.'));
          });
          player.on(window.Hls.Events.MEDIA_ATTACHED, () => player.loadSource(expectedStreamUrl));
          player.attachMedia(media);
          return;
        }
        media.src = expectedStreamUrl;
        media.load();
        return;
      }
      if (source === expectedStreamUrl) finish(null, media);
    };
    const onMediaError = (event) => {
      const media = event.target;
      if ((media?.currentSrc || media?.src) === expectedStreamUrl) {
        finish(new Error('Migaku could not load the selected stream.'));
      }
    };
    document.addEventListener('loadedmetadata', onMetadata, true);
    document.addEventListener('error', onMediaError, true);
  });
  document.addEventListener('MgkPlayerInPageUiBridge', onMigakuBridgeEvent);
  let preparedMedia;
  try {
    videoInput.files = bootstrapTransfer.files;
    videoInput.dispatchEvent(new Event('input', { bubbles: true }));
    videoInput.dispatchEvent(new Event('change', { bubbles: true }));
    const media = await streamMetadata;
    preparedMedia = media;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('Migaku did not start playing the stream.')), 20_000);
      const cleanup = () => {
        clearTimeout(timer);
        media.removeEventListener('playing', onPlaying);
        media.removeEventListener('error', onError);
      };
      const finish = (error) => {
        cleanup();
        if (error) reject(error);
        else resolve();
      };
      const onPlaying = () => finish();
      const onError = () => finish(new Error('Migaku could not start stream playback.'));
      media.addEventListener('playing', onPlaying, { once: true });
      media.addEventListener('error', onError, { once: true });
      Promise.resolve(media.play()).catch(() => finish(new Error('Migaku could not start stream playback.')));
    });
    await wait(500);
    const cueDeadline = Date.now() + 3_000;
    while (Date.now() < cueDeadline && ![...preparedMedia.textTracks].some((track) => (track.cues?.length || 0) > 0)) {
      await wait(100);
    }
    const videoName = preparedMedia.getAttribute('data-mgk-video-name') || '';
    const trackSummary = [...preparedMedia.textTracks].slice(0, 4).map((track) => ({
      language: String(track.language || '').slice(0, 16), mode: track.mode,
      cueCount: track.cues?.length ?? 0,
    }));
    return { ok: true, subtitleFileCount: subtitleFiles.length, unmatchedSubtitleCount, subtitleEventSummary,
      videoName: videoName.slice(0, 160), trackSummary, player: location.href };
  } catch (error) {
    if (preparedMedia) {
      preparedMedia.pause();
      preparedMedia.removeAttribute('src');
      preparedMedia.load();
    }
    throw error;
  } finally {
    document.removeEventListener('MgkPlayerInPageUiBridge', onMigakuBridgeEvent);
    videoInput.removeEventListener('input', countInputEvent, true);
    videoInput.removeEventListener('change', countInputEvent, true);
  }
}

// Runs only in the Stremio tab after the user invokes the toolbar companion.
export function inspectStremioPage() {
  const elements = [...document.querySelectorAll('body, body *')];
  const rootElements = elements.filter((element) =>
    Object.keys(element).some((key) => key.startsWith('__reactContainer$')));
  const rootElement = rootElements[0];
  const fiberKey = rootElement && Object.keys(rootElement).find((key) => key.startsWith('__reactContainer$'));
  const container = fiberKey ? rootElement[fiberKey] : null;
  const candidate = container && typeof container === 'object' ? (container.current || container) : null;
  const rootFiber = candidate && typeof candidate === 'object' && ('memoizedProps' in candidate || 'child' in candidate)
    ? candidate : null;
  const diagnostic = { reactRoots: rootElements.length, rootFiberFound: Boolean(rootFiber), fibersVisited: 0,
    streamProps: 0, subtitleProps: 0, videoElements: document.querySelectorAll('video').length, subtitleKeyNames: [] };
  if (!rootFiber) return { error: 'Stremio player state is unavailable.', diagnostic };
  const props = [];
  const stack = [rootFiber];
  const seen = new Set();
  while (stack.length && seen.size < 15000) {
    const fiber = stack.pop();
    if (!fiber || seen.has(fiber)) continue;
    seen.add(fiber);
    if (fiber.memoizedProps && typeof fiber.memoizedProps === 'object') props.push(fiber.memoizedProps);
    if (fiber.child) stack.push(fiber.child);
    if (fiber.sibling) stack.push(fiber.sibling);
  }
  diagnostic.fibersVisited = seen.size;
  diagnostic.streamProps = props.filter((p) => p.stream && typeof p.stream === 'object' && typeof p.stream.url === 'string').length;
  diagnostic.subtitleProps = props.filter((p) => Array.isArray(p.extraSubtitlesTracks) || Array.isArray(p.subtitlesTracks)).length;
  diagnostic.subtitleKeyNames = [...new Set(props.flatMap((p) => Object.keys(p))
    .filter((key) => /subtitle|track|selected/i.test(key))
    .map((key) => key.replace(/[^a-zA-Z0-9_$-]/g, '').slice(0, 40)).filter(Boolean))].slice(0, 30);
  const subtitleProps = props.find((p) => Array.isArray(p.extraSubtitlesTracks) || Array.isArray(p.subtitlesTracks));
  const selectionProps = props.find((p) => 'selectedExtraSubtitlesTrackId' in p || 'selectedSubtitlesTrackId' in p);
  const controlProps = props.find((p) => p.stream && typeof p.stream === 'object' && typeof p.stream.url === 'string');
  if (!controlProps) return { error: 'Could not read the currently selected stream from Stremio.', diagnostic };
  const trackId = selectionProps?.selectedExtraSubtitlesTrackId || selectionProps?.selectedSubtitlesTrackId || null;
  const titleNode = document.querySelector('[class*="title"], h1');
  const stream = controlProps.stream;
  const selectedTrack = trackId ? [
    ...(subtitleProps?.extraSubtitlesTracks || []),
    ...(subtitleProps?.subtitlesTracks || []),
    ...(stream.subtitles || []),
  ].find((item) => item?.id === trackId) : null;
  const title = titleNode?.textContent?.trim() || document.title.replace(/\s*[-|].*$/, '').trim();
  const hints = stream.behaviorHints || {};
  return {
    title,
    streamFilename: String(hints.filename || stream.filename || '').slice(0, 200),
    selected: { stream },
    streamSubtitles: stream.subtitles || [],
    extraSubtitlesTracks: [
      ...(subtitleProps?.extraSubtitlesTracks || []),
      ...(subtitleProps?.subtitlesTracks || []),
    ],
    selectedSubtitleId: trackId,
    requiresHeaders: Boolean(hints.proxyHeaders || stream.requestHeaders || stream.headers),
    selectedTrackFound: Boolean(selectedTrack),
    diagnostic,
  };
}
