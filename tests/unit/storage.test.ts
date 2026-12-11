import { migrateFishVoiceInstructions, readCredentials, readFishVoiceInstructions, readProvider, readVoiceClones, removeFishVoiceInstructions, writeCredential, writeFishVoiceInstructions, writeVoiceClones } from "../../src/client/services/storage";

describe("storage compatibility", () => {
  it("keeps the established provider and credential keys", () => {
    sessionStorage.setItem("ttsProvider", "xai");
    sessionStorage.setItem("xaiApiKey", "xai-test");
    expect(readProvider()).toBe("xai");
    expect(readCredentials().xai).toBe("xai-test");
    writeCredential("xai", "replacement", true);
    expect(sessionStorage.getItem("xaiApiKey")).toBe("replacement");
  });

  it("round-trips local clone metadata and tolerates invalid JSON", () => {
    writeVoiceClones("minimaxVoiceClones", [{ id: "voice-1", name: "Narrator" }]);
    expect(readVoiceClones("minimaxVoiceClones")).toEqual([{ id: "voice-1", name: "Narrator" }]);
    localStorage.setItem("minimaxVoiceClones", "not-json");
    expect(readVoiceClones("minimaxVoiceClones")).toEqual([]);
  });

  it("keeps Fish Audio instructions separate by stable voice ID and migrates the old session cue to the default voice", () => {
    sessionStorage.setItem("fishVoiceInstructions", "Warm audiobook");
    migrateFishVoiceInstructions();
    writeFishVoiceInstructions("voice-1", "Quick and bright");
    writeFishVoiceInstructions("voice-2", "Quiet suspense");
    sessionStorage.clear();

    expect(readFishVoiceInstructions("")).toBe("Warm audiobook");
    expect(readFishVoiceInstructions("voice-1")).toBe("Quick and bright");
    expect(readFishVoiceInstructions("voice-2")).toBe("Quiet suspense");
    expect(readFishVoiceInstructions("other-voice")).toBe("");
    writeFishVoiceInstructions("voice-1", "");
    removeFishVoiceInstructions("voice-2");
    expect(readFishVoiceInstructions("voice-1")).toBe("");
    expect(readFishVoiceInstructions("voice-2")).toBe("");
    expect(readFishVoiceInstructions("")).toBe("Warm audiobook");
  });

  it("tolerates legacy clone records and removes unused metadata when persisted", () => {
    localStorage.setItem("minimaxVoiceClones", JSON.stringify([{
      id: "voice-1",
      name: "Narrator",
      model: "speech-2.8-hd",
      previewAudio: "obsolete",
      providerResponse: { unused: true }
    }]));

    const voices = readVoiceClones("minimaxVoiceClones");
    expect(voices).toEqual([{ id: "voice-1", name: "Narrator", model: "speech-2.8-hd" }]);
    writeVoiceClones("minimaxVoiceClones", voices);
    expect(JSON.parse(localStorage.getItem("minimaxVoiceClones") || "[]")).toEqual(voices);
  });
});
