import { FISH_AUDIO_MAX_RECORDING_BYTES } from "../shared/fishAudioModels.js";
import { matchesAudioFormat, providerError, withProviderTimeout } from "./providerContracts.js";

const API = "https://api.fish.audio";
const PAGE_SIZE = 100;
const CONTENT_TYPES = new Map([
  ["wav", "audio/wav"],
  ["mp3", "audio/mpeg"],
  ["m4a", "audio/mp4"],
  ["opus", "audio/ogg"]
]);
const VOICE_STATES = new Set(["created", "training", "trained", "failed"]);
const MAX_BASE64_LENGTH = Math.ceil(FISH_AUDIO_MAX_RECORDING_BYTES / 3) * 4;
export const FISH_AUDIO_UPLOAD_BODY_LIMIT = MAX_BASE64_LENGTH + 16_384;
const SENTENCES = new Intl.Segmenter(undefined, { granularity: "sentence" });
const DRAMA_3_MARKUP = /\[[^[\]]*\]|<\|phoneme_start\|>[^<]*<\|phoneme_end\|>|<\|[^|\r\n]+\|>|<\/?[a-z][\w:-]*>/giu;
const ENGLISH_TITLES = /\b(?:Mr|Mrs|Ms|Mx|Dr|Prof|Rev|St|Sr|Jr)\.(?=[ \t]+\p{L})/giu;
const INSTRUCTIONS_LABEL = "bigTTS Drama 3 instructions: ";
const INSTRUCTIONS_ENTRY = /(^|\r?\n\r?\n)bigTTS Drama 3 instructions: ("[^\r\n]*")(?=\r?\n|$)/gu;

const badRequest = (message) => Object.assign(new Error(message), { status: 400 });

function readInstructionsEntry(description) {
  if (typeof description !== "string") return undefined;
  for (const match of description.matchAll(INSTRUCTIONS_ENTRY)) {
    try {
      return { match, instructions: JSON.parse(match[2]) };
    } catch {
      // Leave malformed or manually written entries in the description.
    }
  }
}

function normalizeVoice(voice) {
  if (voice?.type !== "tts" || typeof voice._id !== "string" || !voice._id.trim() || !VOICE_STATES.has(voice.state)) {
    throw new Error("Fish Audio returned incomplete voice information.");
  }
  const entry = readInstructionsEntry(voice.description);
  return { id: voice._id, name: String(voice.title || voice._id), status: voice.state,
    ...(entry ? { drama3Instructions: entry.instructions } : {}) };
}

function requireField(value, message) {
  if (typeof value !== "string" || !value.trim()) throw badRequest(message);
  return value.trim();
}

async function requestFishAudio(path, apiKey, { method = "GET", body, headers, signal, read }) {
  return withProviderTimeout(async (providerSignal) => {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${apiKey}`, ...headers },
      body,
      signal: providerSignal
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const error = providerError("Fish Audio", response, body, `Request returned HTTP ${response.status}.`);
      const requestId = response.headers.get("x-request-id") || response.headers.get("request-id");
      if (requestId) error.details.requestId = requestId;
      throw error;
    }
    return read(response);
  }, signal);
}

function requestVoice(path, apiKey, { read = (response) => response.json(), ...options } = {}) {
  return requestFishAudio(path, apiKey, { ...options, read });
}

export async function listFishAudioVoices(apiKey) {
  const voices = new Map();
  const seen = new Set();
  for (let page = 1; ; page += 1) {
    const result = await requestVoice(`/model?self=true&page_size=${PAGE_SIZE}&page_number=${page}`, apiKey);
    if (!Array.isArray(result?.items)) throw new Error("Fish Audio returned an incomplete voice list.");
    const previousSize = seen.size;
    for (const item of result.items) {
      if (!item?._id) throw new Error("Fish Audio returned a voice without an ID.");
      seen.add(item._id);
      if (item.type !== "tts") continue;
      const voice = normalizeVoice(item);
      voices.set(voice.id, voice);
    }
    const hasMore = result.has_more ?? (Number.isFinite(result.total) && result.total_is_exact !== false
      ? page * PAGE_SIZE < result.total : result.items.length === PAGE_SIZE);
    if (!hasMore) return [...voices.values()];
    if (seen.size === previousSize) throw new Error("Fish Audio returned a voice page without new entries. Refresh the library to try again.");
  }
}

function voicePath(voiceId) {
  const id = requireField(voiceId, "Choose a Fish Audio voice first.");
  if (!/^[a-z0-9_-]+$/i.test(id)) throw badRequest("Choose a valid Fish Audio voice ID.");
  return `/model/${id}`;
}

export async function getFishAudioVoice(apiKey, voiceId) {
  return normalizeVoice(await requestVoice(voicePath(voiceId), apiKey));
}

export async function renameFishAudioVoice(apiKey, voiceId, name) {
  const title = requireField(name, "Enter a name for the Fish Audio voice.");
  await requestVoice(voicePath(voiceId), apiKey, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
    read: (response) => response.arrayBuffer()
  });
  return { id: voiceId.trim(), name: title };
}

export async function saveFishAudioVoiceInstructions(apiKey, voiceId, value) {
  if (typeof value !== "string") throw badRequest("Voice instructions must be text.");
  const path = voicePath(voiceId);
  const record = await requestVoice(path, apiKey);
  const voice = normalizeVoice(record);
  const description = record.description ?? "";
  if (typeof description !== "string" || voice.id !== voiceId.trim()) {
    throw new Error("Fish Audio returned incomplete voice information.");
  }
  const instructions = value.trim();
  const entry = readInstructionsEntry(description);
  // An explicit empty value prevents older browser copies from returning after a clear.
  const line = INSTRUCTIONS_LABEL + JSON.stringify(instructions);
  const updatedDescription = entry
    ? description.replace(entry.match[0], () => entry.match[1] + line)
    : description ? `${description}\n\n${line}` : line;
  if (updatedDescription !== description) {
    await requestVoice(path, apiKey, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ description: updatedDescription }),
      read: (response) => response.arrayBuffer()
    });
  }
  return { id: voice.id, drama3Instructions: instructions };
}

export async function deleteFishAudioVoice(apiKey, voiceId) {
  await requestVoice(voicePath(voiceId), apiKey, { method: "DELETE", read: (response) => response.arrayBuffer() });
}

export async function createFishAudioVoice(apiKey, { name, filename, audio, transcript }) {
  const title = requireField(name, "Enter a name for the Fish Audio voice.");
  const recordingName = requireField(filename, "Choose a Fish Audio reference recording.").split(/[/\\]/).at(-1);
  const format = recordingName.match(/\.([^.]+)$/)?.[1].toLowerCase();
  const contentType = CONTENT_TYPES.get(format);
  if (!contentType) throw badRequest("Choose a WAV, MP3, M4A, or Opus recording.");
  if (typeof audio !== "string" || !audio) throw badRequest("Choose a nonempty reference recording.");
  if (audio.length > MAX_BASE64_LENGTH) throw badRequest("The recording must be 20 MiB or smaller.");
  const bytes = Buffer.from(audio, "base64");
  if (bytes.length > FISH_AUDIO_MAX_RECORDING_BYTES) throw badRequest("The recording must be 20 MiB or smaller.");
  const formatMatches = format === "opus"
    ? bytes.subarray(0, 4).toString("ascii") === "OggS" && bytes.subarray(0, 512).includes("OpusHead")
    : matchesAudioFormat(bytes, format);
  if (bytes.toString("base64") !== audio || !formatMatches) throw badRequest("The recording contents must match its audio format.");
  if (transcript !== undefined && typeof transcript !== "string") throw badRequest("The reference transcript must be text.");

  const form = new FormData();
  form.append("type", "tts");
  form.append("title", title);
  form.append("train_mode", "fast");
  form.append("visibility", "private");
  form.append("generate_sample", "false");
  form.append("voices", new Blob([bytes], { type: contentType }), recordingName);
  if (transcript?.trim()) form.append("texts", transcript.trim());
  return normalizeVoice(await requestVoice("/model", apiKey, { method: "POST", body: form }));
}

function applyVoiceInstructions(text, instructions) {
  if (!instructions) return text;
  // Mask markup without changing its offsets so punctuation inside a cue or
  // phoneme block does not create a sentence boundary.
  const masked = text
    .replace(DRAMA_3_MARKUP, (tag) => (tag.startsWith("</") ? ")" : "X").repeat(tag.length))
    .replace(ENGLISH_TITLES, (title) => title.slice(0, -1) + " ");
  const cue = `[${instructions}] `;
  return Array.from(SENTENCES.segment(masked), ({ index, segment }) => {
    const original = text.slice(index, index + segment.length);
    if (!original.replace(DRAMA_3_MARKUP, "").trim()) return original;
    return original.replace(/^\s*(?:<\|speaker:\d+\|>\s*)?/u, (leading) => leading + cue);
  }).join("");
}

export async function synthesizeFishAudioSpeech(text, options, apiKey, signal) {
  return requestFishAudio("/v1/tts", apiKey, {
    method: "POST",
    headers: { "Content-Type": "application/json", model: options.model },
    body: JSON.stringify({
      text: applyVoiceInstructions(text, options.fishVoiceInstructions),
      format: "mp3",
      sample_rate: 44_100,
      prosody: { speed: options.speed },
      ...(options.voice ? { reference_id: options.voice } : {})
    }),
    signal,
    read: async (response) => {
      const audio = Buffer.from(await response.arrayBuffer());
      if (!matchesAudioFormat(audio, "mp3")) {
        throw providerError("Fish Audio", response, null, "Synthesis returned invalid MP3 audio.");
      }
      return audio;
    }
  });
}
