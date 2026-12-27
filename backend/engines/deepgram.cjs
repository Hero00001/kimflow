const fs = require('fs');
const { cleanupText } = require('../cleanup.cjs');
const { deepgramVocabParams } = require('../vocabulary.cjs');
const { awaitAbortable } = require('../recorder-decisions.cjs');

const DEEPGRAM_MODELS = {
  'nova-3': { label: 'Nova 3', value: 'nova-3' },
  'nova-2': { label: 'Nova 2', value: 'nova-2' },
};

// Languages Nova 3 can transcribe as a single language (Deepgram docs).
// A request for any other specific language must go to nova-2, whose
// single-language coverage is far wider.
const NOVA3_LANGUAGES = new Set(['en', 'es', 'fr', 'de', 'pt', 'it', 'hi', 'ru', 'ja', 'nl']);

function normalizeLanguage(language) {
  const value = typeof language === 'string' ? language.trim().toLowerCase() : '';
  return value || 'auto';
}

/**
 * The request language config for a concrete model.
 *
 * nova-3 has no true auto-detect: its multilingual mode is `language: multi`.
 * nova-2 MUST NOT be given `language=multi` (that combo fails or produces
 * garbage) — its auto mode is `detect_language: true`.
 */
function languageConfig(language, model) {
  const lang = normalizeLanguage(language);
  if (lang === 'auto') {
    return model === 'nova-2' ? { detect_language: true } : { language: 'multi' };
  }
  return { language: lang };
}

/**
 * Resolve the settings model + input language into the ACTUAL request model
 * and language config.
 *
 * - 'nova-3' / 'nova-2' are honoured as chosen (language config adapts).
 * - Anything else — the default 'auto', or the legacy removed 'whisper' —
 *   falls back smartly: nova-3 with `multi` for auto-detect; nova-3 for a
 *   language it supports; nova-2 otherwise.
 *
 * @param {string} language input language code or 'auto'
 * @param {string} model stored model setting
 * @returns {{model: string, language?: string, detect_language?: boolean}}
 */
function resolveDeepgramModel(language, model) {
  const lang = normalizeLanguage(language);
  if (model === 'nova-2') {
    return { model, ...languageConfig(lang, 'nova-2') };
  }
  if (model === 'nova-3') {
    // An EXPLICIT nova-3 for a language nova-3 cannot transcribe single-
    // handed is downgraded to nova-2 exactly like 'auto' — otherwise the
    // API rejects the request or garbles the transcript (F-07).
    if (lang !== 'auto' && !NOVA3_LANGUAGES.has(lang)) {
      return { model: 'nova-2', language: lang };
    }
    return { model: 'nova-3', ...languageConfig(lang, 'nova-3') };
  }
  if (lang === 'auto') return { model: 'nova-3', ...languageConfig(lang, 'nova-3') };
  if (NOVA3_LANGUAGES.has(lang)) return { model: 'nova-3', language: lang };
  return { model: 'nova-2', language: lang };
}

function deepgramOptions(language, model) {
  return { ...resolveDeepgramModel(language, model), smart_format: true, numerals: true };
}

function debugLog(message, payload) {
  if (process.env.KIMFLOW_DEBUG !== '1') return;
  if (typeof payload === 'object') {
    console.log(`[KimFlow] ${message}`, JSON.stringify(payload, null, 2));
  } else {
    console.log(`[KimFlow] ${message}`, payload);
  }
}

function throwIfAborted(signal) {
  if (signal?.aborted) {
    const error = new Error('Transcription aborted');
    error.name = 'AbortError';
    throw error;
  }
}

// Error text ends up in the settings dialog, which shows a single line, so
// nothing longer than this is worth building.
const MAX_ERROR_CHARS = 200;

function singleLine(text) {
  const collapsed = String(text).replace(/\s+/g, ' ').trim();
  return collapsed.length > MAX_ERROR_CHARS
    ? `${collapsed.slice(0, MAX_ERROR_CHARS - 1).trimEnd()}…`
    : collapsed;
}

// SDK errors carry the API response body; the raw `message` is a multi-line
// dump of status + JSON body, so prefer the API's own sentence when present.
function sdkErrorMessage(error) {
  const body = error?.body;
  if (body && typeof body === 'object') {
    const detail = body.err_msg || body.message;
    if (typeof detail === 'string' && detail.trim()) return singleLine(detail);
  }
  const raw = error?.message || String(error ?? '');
  // A body that is not JSON — a proxy's HTML error page, say — arrives as
  // `Status code: 502\nBody: "<html>\n  …"`. The body is the useful half, and
  // the escaped newlines have to go before it can read as one line.
  const bodyLine = /(?:^|\n)\s*Body:\s*([\s\S]*)$/.exec(raw);
  if (!bodyLine) return singleLine(raw);
  const value = bodyLine[1]
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\\[nrt]/g, ' ');
  return singleLine(value) || singleLine(raw);
}

// The SDK caps every request at 60s unless told otherwise, which a long
// recording can exceed, and it can abort the in-flight request itself once the
// caller's signal fires.
function sdkRequestOptions(signal) {
  return { timeoutInSeconds: 300, abortSignal: signal || undefined };
}

async function transcribe(apiKey, audioPath, language, model, signal, polishMode, vocabulary) {
  throwIfAborted(signal);
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('Deepgram API key not set. Please enter your API key in settings.');

  const audioBuffer = fs.readFileSync(audioPath);
  debugLog('Deepgram: audio loaded', { bytes: audioBuffer.length, file: audioPath });
  const { DeepgramClient } = require('@deepgram/sdk');
  const deepgram = new DeepgramClient({ apiKey: key });
  // Vocabulary params key off the RESOLVED model ('nova-2' vs 'nova-3' use
  // different request params), not the raw stored setting.
  const resolved = resolveDeepgramModel(language, model);
  const options = { ...deepgramOptions(language, model), ...deepgramVocabParams(resolved.model, vocabulary) };

  const query = new URL('https://api.deepgram.com/v1/listen');
  for (const keyName of Object.keys(options)) {
    const value = options[keyName];
    if (Array.isArray(value)) {
      for (const entry of value) query.searchParams.append(keyName, String(entry));
    } else {
      query.searchParams.append(keyName, String(value));
    }
  }
  debugLog('Deepgram: request URL', query.toString());

  let response;
  try {
    // The file is always the WAV written by the recorder, so say so explicitly:
    // a bare Buffer uploads as application/octet-stream with no content type.
    response = await awaitAbortable(
      deepgram.listen.v1.media.transcribeFile(
        { data: audioBuffer, contentType: 'audio/wav' },
        options,
        sdkRequestOptions(signal),
      ),
      signal,
    );
  } catch (error) {
    throwIfAborted(signal);
    throw new Error(`Deepgram request failed: ${sdkErrorMessage(error)}`);
  }
  throwIfAborted(signal);
  debugLog('Deepgram: response received', response?.metadata ? {
    duration: response.metadata?.duration,
    channels: response.metadata?.channels,
    models: response.metadata?.models,
    requestId: response.metadata?.request_id,
  } : response);

  // The client returns the transcript response itself and rejects on any API
  // error, so there is no `{ result, error }` envelope to unwrap.
  const result = response;
  const metadata = result?.metadata || {};
  const channel = result?.results?.channels?.[0];
  const alternative = channel?.alternatives?.[0];
  const transcript = typeof alternative?.transcript === 'string' ? alternative.transcript.trim() : '';
  // nova-2 auto-detect sends `detect_language` instead of `language`, so the
  // requested language can be absent from the options.
  const requestedLanguage = typeof options.language === 'string' ? options.language : null;
  const detectedLanguage = alternative?.languages?.[0]
    || channel?.detected_language
    || channel?.detectedLanguage
    || null;

  if (!transcript) {
    const diagnostics = {
      requestedLanguage,
      detectedLanguage,
      resolvedModel: resolved.model,
      audioDurationSeconds: metadata.duration ?? null,
      channels: result?.results?.channels?.length ?? 0,
      alternatives: channel?.alternatives?.length ?? 0,
      words: alternative?.words?.length ?? 0,
      url: query.toString(),
    };
    debugLog('Deepgram: empty transcript', diagnostics);
    const hint = requestedLanguage === 'multi'
      ? 'Deepgram found no speech in its multilingual set. If a specific input language is selected, try setting Input Language to Auto Detect so matched-language speech can be transcribed.'
      : requestedLanguage
        ? `Deepgram found no speech for language "${requestedLanguage}" on ${resolved.model}. If you are speaking a different language, set Input Language to Auto Detect so KimFlow asks Deepgram to transcribe multilingual audio.`
        : `Deepgram language detection on ${resolved.model} found no speech. Check that the recording contains audible speech, or set Input Language to a specific language.`;
    throw new Error(`Deepgram produced no transcript${metadata.duration ? ` (audio length ${metadata.duration.toFixed(1)}s)` : ''}. ${hint}`);
  }

  debugLog('Deepgram: transcript parsed', {
    detectedLanguage,
    words: alternative?.words?.length ?? 0,
    length: transcript.length,
  });
  return { text: cleanupText(transcript, polishMode), detectedLanguage };
}

async function testConnection(apiKey, timeoutMs = 15000) {
  const key = String(apiKey || '').trim();
  if (!key) throw new Error('Deepgram API key not set.');
  const { DeepgramClient } = require('@deepgram/sdk');
  const deepgram = new DeepgramClient({ apiKey: key });
  // Speechmatics has a 15s timeout; an unbounded getProjects() left the
  // settings button hanging disabled forever (F-17).
  const projects = deepgram.manage.v1.projects.list();
  if (projects && typeof projects.catch === 'function') {
    // The loser of the race must never become an unhandled rejection.
    projects.catch(() => {});
  }
  let timer;
  try {
    await Promise.race([
      projects,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out after ${Math.round(timeoutMs / 1000)} seconds`)), timeoutMs);
      }),
    ]);
    // A rejected key now rejects the promise instead of resolving to
    // `{ error }`, so reaching this point means the key was accepted.
    return { ok: true, message: 'Connection successful' };
  } catch (error) {
    const msg = sdkErrorMessage(error);
    throw new Error(`Deepgram connection failed: ${msg}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = { transcribe, testConnection, deepgramOptions, resolveDeepgramModel, languageConfig, DEEPGRAM_MODELS, NOVA3_LANGUAGES };
