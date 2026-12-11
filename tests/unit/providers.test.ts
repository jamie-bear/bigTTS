import { OPENROUTER_GEMINI_31_TTS_MODEL, activeSegmentLimits, GEMINI_VOICES, isOpenRouterGemini31Model, isOpenRouterPcmModel, knownModelVoiceGender, PROVIDER_ORDER, PROVIDERS, sortVoiceOptions, voiceGenderLabel } from "../../src/client/config/providers";

describe("provider registry", () => {
  it("lists Google once while retaining both access routes", () => {
    expect(PROVIDER_ORDER).toEqual(["openrouter", "fish", "minimax", "xai", "gemini", "resemble"]);
    expect(Object.keys(PROVIDERS)).toHaveLength(7);
    expect(PROVIDERS.gemini.label).toBe("Google: Gemini 3.1 Flash TTS");
    expect(PROVIDERS.google.label).toBe(PROVIDERS.gemini.label);
  });

  it("applies the quality-first OpenRouter Gemini segment limits", () => {
    expect(isOpenRouterPcmModel("google/gemini-tts")).toBe(true);
    expect(isOpenRouterGemini31Model(OPENROUTER_GEMINI_31_TTS_MODEL)).toBe(true);
    expect(isOpenRouterGemini31Model("google/gemini-tts")).toBe(false);
    expect(activeSegmentLimits("openrouter", OPENROUTER_GEMINI_31_TTS_MODEL)).toEqual({ defaultSegmentChars: 500, maxSegmentChars: 2500 });
    expect(activeSegmentLimits("openrouter", "google/gemini-tts")).toEqual({ defaultSegmentChars: 2500, maxSegmentChars: 12000 });
    expect(activeSegmentLimits("openrouter", "mistral/voxtral-mini-tts")).toEqual({ defaultSegmentChars: 2500, maxSegmentChars: 12000 });
    expect(PROVIDERS.gemini.defaultSegmentChars).toBe(500);
    expect(PROVIDERS.google.defaultSegmentChars).toBe(500);
    expect(PROVIDERS.xai.defaultSegmentChars).toBe(2500);
  });

  it("sorts voices and maps provider gender metadata to consistent text labels", () => {
    expect(sortVoiceOptions([{ value: "z", label: "Zulu" }, { value: "a", label: "alpha" }]).map(({ value }) => value)).toEqual(["a", "z"]);
    expect(voiceGenderLabel("female")).toBe("Female");
    expect(voiceGenderLabel("male")).toBe("Male");
    expect(voiceGenderLabel("neutral")).toBe("Neutral");
    expect(voiceGenderLabel("unsupported-value")).toBe("");
    expect(GEMINI_VOICES.every((voice) => Boolean(voice.gender))).toBe(true);
    expect(knownModelVoiceGender("google/gemini-tts", "Kore")).toBe("female");
    expect(knownModelVoiceGender("x-ai/grok-tts", "sal")).toBe("neutral");
  });

  it.each(["google/gemini-3.1-flash-tts-preview", "google/gemini-3.8-flash-tts", "google/gemini-3.8-flash-lite-tts"])("applies shared semantic limits to %s", (model) => {
    expect(activeSegmentLimits("openrouter", model)).toEqual({ defaultSegmentChars: 500, maxSegmentChars: 2500 });
    expect(activeSegmentLimits("xai", model)).toEqual({ defaultSegmentChars: 2500, maxSegmentChars: 12000 });
  });
});
