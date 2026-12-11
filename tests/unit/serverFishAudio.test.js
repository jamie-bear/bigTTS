import { afterEach, describe, expect, it, vi } from "vitest";
import { createNarrationSession } from "../../src/server.js";
import { createFishAudioVoice, deleteFishAudioVoice, getFishAudioVoice, listFishAudioVoices, renameFishAudioVoice, saveFishAudioVoiceInstructions } from "../../src/server/fishAudio.js";

const MP3 = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0]);
const voice = (id, state = "trained", type = "tts") => ({ _id: id, title: "Narrator", state, type });
const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
const audioResponse = () => new Response(MP3, { headers: { "Content-Type": "audio/mpeg" } });

afterEach(() => vi.unstubAllGlobals());

describe("Fish Audio cloud voice management", () => {
  it("loads all pages of workspace-owned voices and keeps only TTS voices", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({
      items: [voice("voice-1", "trained"), voice("svc-1", "trained", "svc")], total: 3, has_more: true
    })).mockResolvedValueOnce(json({ items: [voice("voice-2", "failed")], total: 3, has_more: false }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(listFishAudioVoices("fish-key")).resolves.toEqual([
      { id: "voice-1", name: "Narrator", status: "trained" },
      { id: "voice-2", name: "Narrator", status: "failed" }
    ]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://api.fish.audio/model?self=true&page_size=100&page_number=1",
      "https://api.fish.audio/model?self=true&page_size=100&page_number=2"
    ]);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer fish-key");
  });

  it("uploads a private clone once, then reads its training state by voice ID", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json(voice("cloud-voice", "training"), 201))
      .mockResolvedValueOnce(json(voice("cloud-voice")));
    vi.stubGlobal("fetch", fetchMock);
    const result = await createFishAudioVoice("fish-key", {
      name: " My narrator ", filename: "narrator.mp3", audio: Buffer.from(MP3).toString("base64"), transcript: " A sample. "
    });
    expect(result).toEqual({ id: "cloud-voice", name: "Narrator", status: "training" });
    const [url, { method, headers, body }] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.fish.audio/model");
    expect(method).toBe("POST");
    expect(headers).toEqual({ Authorization: "Bearer fish-key" });
    expect(Object.fromEntries(body)).toMatchObject({
      type: "tts", title: "My narrator", train_mode: "fast", visibility: "private", generate_sample: "false", texts: "A sample."
    });
    const recording = body.get("voices");
    expect(recording.name).toBe("narrator.mp3");
    const buffer = await new Promise((resolve, reject) => {
      const reader = new globalThis.FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsArrayBuffer(recording);
    });
    expect(new Uint8Array(buffer)).toEqual(MP3);
    await expect(getFishAudioVoice("fish-key", result.id)).resolves.toMatchObject({ status: "trained" });
    expect(fetchMock.mock.calls[1][0]).toBe("https://api.fish.audio/model/cloud-voice");
  });

  it("handles empty rename and delete responses and rejects invalid upload data before sending", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(renameFishAudioVoice("fish-key", "cloud-voice", "New name")).resolves.toEqual({ id: "cloud-voice", name: "New name" });
    await deleteFishAudioVoice("fish-key", "cloud-voice");
    await expect(createFishAudioVoice("fish-key", { name: "Invalid", filename: "fake.wav", audio: "AQIDBA==" })).rejects.toThrow("match its audio format");
    await expect(deleteFishAudioVoice("fish-key", "..")).rejects.toThrow("valid Fish Audio voice ID");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([url, request]) => [url, request.method, request.body])).toEqual([
      ["https://api.fish.audio/model/cloud-voice", "PATCH", JSON.stringify({ title: "New name" })],
      ["https://api.fish.audio/model/cloud-voice", "DELETE", undefined]
    ]);
  });

  it("saves, reads, replaces, and clears Drama 3 instructions alongside the original description", async () => {
    const original = "Australian narrator.\r\n\r\nUse for audiobooks.";
    const record = { ...voice("cloud-voice"), description: original, tags: ["English"] };
    const fetchMock = vi.fn(async (url, { method, body }) => {
      if (method === "PATCH") {
        expect(url).toBe("https://api.fish.audio/model/cloud-voice");
        expect(Object.keys(JSON.parse(body))).toEqual(["description"]);
        record.description = JSON.parse(body).description;
        return new Response(null, { status: 204 });
      }
      return url.includes("?self=true") ? json({ items: [record] }) : json(record);
    });
    vi.stubGlobal("fetch", fetchMock);

    const instructions = "Warm, with a \"smile\".\nFinish quietly.";
    await expect(saveFishAudioVoiceInstructions("fish-key", "cloud-voice", ` ${instructions} `)).resolves.toEqual({
      id: "cloud-voice", drama3Instructions: instructions
    });
    expect(record.description).toBe(`${original}\n\nbigTTS Drama 3 instructions: ${JSON.stringify(instructions)}`);
    await expect(listFishAudioVoices("fish-key")).resolves.toMatchObject([{ drama3Instructions: instructions }]);

    record.description += "\n\nNotes added in Fish Audio.";
    await saveFishAudioVoiceInstructions("fish-key", "cloud-voice", "Brisk");
    expect(record.description).toBe(`${original}\n\nbigTTS Drama 3 instructions: "Brisk"\n\nNotes added in Fish Audio.`);
    await saveFishAudioVoiceInstructions("fish-key", "cloud-voice", "");
    await expect(getFishAudioVoice("fish-key", "cloud-voice")).resolves.toMatchObject({ drama3Instructions: "" });
    expect(record.description).toBe(`${original}\n\nbigTTS Drama 3 instructions: ""\n\nNotes added in Fish Audio.`);
  });
});

function narration(model, voiceId = "cloud-voice", { text = "Read this with my narrator.", ...settings } = {}) {
  const events = [];
  const chunks = [];
  const session = createNarrationSession({
    readyState: 1,
    send(value) { if (Buffer.isBuffer(value)) chunks.push(value); else events.push(JSON.parse(value)); }
  });
  session.handleClientMessage({
    type: "start", apiKey: "fish-key", text,
    options: { provider: "fish", model, voice: voiceId, speed: 1.7, ...settings }
  });
  return { session, events, chunks };
}

describe("direct Fish Audio narration", () => {
  it.each(["s3-pro-free", "s3-pro", "s2.1-pro-free", "s2.1-pro", "s2-pro", "drama-3", "s1"])(
    "uses the same stored voice ID with %s and emits MP3 on the narration stream",
    async (model) => {
      const fetchMock = vi.fn(async () => audioResponse());
      vi.stubGlobal("fetch", fetchMock);
      const { events, chunks } = narration(model);
      await vi.waitFor(() => expect(events.some(({ type }) => type === "complete")).toBe(true));
      expect(events.find(({ type }) => type === "meta")).toMatchObject({ audioEncoding: "mpeg", sampleRate: 44100 });
      expect(chunks).toEqual([Buffer.from(MP3)]);
      expect(fetchMock).toHaveBeenCalledOnce();
      const [url, request] = fetchMock.mock.calls[0];
      expect(url).toBe("https://api.fish.audio/v1/tts");
      expect(request.headers).toMatchObject({ Authorization: "Bearer fish-key", model });
      expect(JSON.parse(request.body)).toEqual({
        text: "Read this with my narrator.", format: "mp3", sample_rate: 44100,
        prosody: { speed: 1.7 }, reference_id: "cloud-voice"
      });
    }
  );

  it("surfaces Fish Audio rate-limit diagnostics and retries the same segment on request", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: "Slow down" }), { status: 429, headers: { "x-request-id": "fish-429" } }))
      .mockResolvedValueOnce(audioResponse());
    vi.stubGlobal("fetch", fetchMock);
    const { session, events } = narration("s3-pro-free");
    await vi.waitFor(() => expect(events.find(({ type }) => type === "segmentFailed")).toMatchObject({
      message: "Fish Audio: Slow down", details: { status: 429, providerName: "Fish Audio", requestId: "fish-429" }
    }));
    expect(fetchMock).toHaveBeenCalledOnce();
    session.handleClientMessage({ type: "retrySegment" });
    await vi.waitFor(() => expect(events.some(({ type }) => type === "complete")).toBe(true));
    expect(fetchMock.mock.calls[1][1].body).toBe(fetchMock.mock.calls[0][1].body);
  });

  it("prefixes every Drama 3 sentence in each segment and retry with the same voice instructions", async () => {
    const fetchMock = vi.fn(async () => audioResponse())
      .mockResolvedValueOnce(json({ message: "Slow down" }, 429));
    vi.stubGlobal("fetch", fetchMock);
    const firstSentence = "The first passage moves quietly through the empty house.";
    const secondSentence = "The second passage leads down the long corridor.";
    const first = Array(4).fill(firstSentence).join(" ");
    const second = "[whisper] " + Array(4).fill(secondSentence).join(" ");
    const { session, events } = narration("drama-3", "cloud-voice", {
      text: first + "\n\n" + second, segmentChars: 300, fishVoiceInstructions: " [Warm and unhurried]\nwith quiet suspense "
    });
    await vi.waitFor(() => expect(events.find(({ type }) => type === "segmentFailed")).toBeDefined());
    session.handleClientMessage({ type: "retrySegment" });
    await vi.waitFor(() => expect(events.some(({ type }) => type === "complete")).toBe(true));

    const requests = fetchMock.mock.calls.map(([, request]) => JSON.parse(request.body));
    const cue = "[Warm and unhurried with quiet suspense] ";
    const firstDirected = Array(4).fill(cue + firstSentence).join(" ");
    const secondDirected = [cue + "[whisper] " + secondSentence, ...Array(3).fill(cue + secondSentence)].join(" ");
    expect(requests.map(({ text }) => text)).toEqual([firstDirected, firstDirected, secondDirected]);
    for (const request of requests) expect(request).toMatchObject({ reference_id: "cloud-voice", prosody: { speed: 1.7 } });
  });

  it("directs each spoken line and leaves authored Drama 3 cues and phonemes intact", async () => {
    const fetchMock = vi.fn(async () => audioResponse());
    vi.stubGlobal("fetch", fetchMock);
    const lines = [
      "Dr. Reed said hello. [quiet, wait... listening] Come inside.",
      "[short pause]",
      "<whisper>Keep the door shut.</whisper>",
      "<|phoneme_start|>N IY1 L<|phoneme_end|> waited. 第二句。第三句。"
    ];
    const { events } = narration("drama-3", "cloud-voice", { text: lines.join("\n"), fishVoiceInstructions: "Warm" });
    await vi.waitFor(() => expect(events.some(({ type }) => type === "complete")).toBe(true));

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).text).toBe([
      "[Warm] Dr. Reed said hello. [Warm] [quiet, wait... listening] Come inside.",
      "[short pause]",
      "[Warm] <whisper>Keep the door shut.</whisper>",
      "[Warm] <|phoneme_start|>N IY1 L<|phoneme_end|> waited. [Warm] 第二句。[Warm] 第三句。"
    ].join("\n"));
  });

  it.each([
    ["s3-pro", "Warm and unhurried"],
    ["drama-3", " [ ] "]
  ])("sends the original text with %s when voice instructions do not apply", async (model, fishVoiceInstructions) => {
    const fetchMock = vi.fn(async () => audioResponse());
    vi.stubGlobal("fetch", fetchMock);
    const text = "[quietly] Read this with my narrator.";
    const { events } = narration(model, "cloud-voice", { text, fishVoiceInstructions });
    await vi.waitFor(() => expect(events.some(({ type }) => type === "complete")).toBe(true));
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).text).toBe(text);
  });

  it("defaults to Drama 3 and the provider voice when omitted and rejects unknown model IDs", async () => {
    const fetchMock = vi.fn(async () => audioResponse());
    vi.stubGlobal("fetch", fetchMock);
    const invalid = narration("missing");
    await vi.waitFor(() => expect(invalid.events.find(({ type }) => type === "error")?.message).toContain("Select a supported Fish Audio speech model"));
    expect(fetchMock).not.toHaveBeenCalled();
    const valid = narration(undefined, "");
    await vi.waitFor(() => expect(valid.events.some(({ type }) => type === "complete")).toBe(true));
    expect(fetchMock.mock.calls[0][1].headers.model).toBe("drama-3");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).not.toHaveProperty("reference_id");
  });
});
