import { useEffect, useRef, useState } from "react";
import { FISH_REFERENCE_MAX_MIB, FISH_REFERENCE_MAX_TRANSCRIPT_CHARS } from "../../shared/fishVoiceReference.js";
import type { useBigTtsController } from "../hooks/useBigTtsController";
import { deleteFishVoice, listFishVoices, saveFishVoice, type FishVoiceSummary } from "../services/fishVoiceLibrary";
import { Button, Disclosure, SelectField } from "./ui/Controls";
import { Icon } from "./ui/Icon";

type Controller = ReturnType<typeof useBigTtsController>;

export function FishVoiceClone({ controller, sessionActive }: { controller: Controller; sessionActive: boolean }) {
  const { state, actions } = controller;
  const reference = state.fishReference;
  const savedVoice = reference?.savedVoice;
  const [voices, setVoices] = useState<FishVoiceSummary[]>([]);
  const [name, setName] = useState("");
  const [operation, setOperation] = useState<"loading" | "saving" | "deleting" | null>("loading");
  const [libraryError, setLibraryError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const recordingInput = useRef<HTMLInputElement>(null);
  const locked = sessionActive || operation === "saving" || operation === "deleting";
  const canDelete = savedVoice && reference?.status !== "reading";

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const voices = await listFishVoices();
        if (active) setVoices(voices);
      } catch {
        if (active) setLibraryError("Could not load saved voices in this browser.");
      } finally {
        if (active) setOperation(null);
      }
    }
    void load();
    return () => { active = false; };
  }, []);

  async function saveVoice() {
    if (reference?.status !== "ready" || savedVoice || !name.trim() || operation || sessionActive) return;
    setOperation("saving");
    setLibraryError("");
    try {
      const voice = await saveFishVoice(name.trim(), { recording: reference.recording, transcript: reference.reference.transcript });
      setVoices((current) => [...current, voice]);
      setName("");
      actions.replaceFishReference(reference, { ...reference, savedVoice: voice });
    } catch (error) {
      setLibraryError(error instanceof DOMException && error.name === "QuotaExceededError"
        ? "Browser storage is full. Remove a saved voice or choose a smaller recording."
        : "Could not save this voice in the browser. You can still use the recording for narration.");
    } finally {
      setOperation(null);
    }
  }

  async function deleteVoice() {
    if (!reference || !canDelete || confirmDelete !== savedVoice.id || locked) return;
    setOperation("deleting");
    setLibraryError("");
    try {
      await deleteFishVoice(savedVoice.id);
      setVoices((current) => current.filter(({ id }) => id !== savedVoice.id));
      actions.replaceFishReference(reference, null);
      setConfirmDelete(null);
    } catch {
      setLibraryError("Could not delete this saved voice. Try again.");
    } finally {
      setOperation(null);
    }
  }

  const selectOptions = voices
    .map((voice) => ({ value: String(voice.id), label: voice.name }))
    .sort((left, right) => left.label.localeCompare(right.label));
  const placeholder = operation === "loading" ? "Loading saved voices…" : voices.length ? "Choose a voice" : "No saved voices yet";

  return <Disclosure className="voice-tools-panel" summary={<><Icon name="user" />Voice cloning</>}
    meta={reference?.status === "ready" ? (savedVoice ? "Saved voice" : "Reference ready") : undefined} bodyClassName="voice-library fish-reference">
    <SelectField id="fishSavedVoice" label="Saved voice" value={savedVoice ? String(savedVoice.id) : ""}
      options={[{ value: "", label: placeholder }, ...selectOptions]} disabled={locked || !voices.length}
      helper="Saved voices are available when you reopen bigTTS in this browser."
      onChange={(event) => {
        setConfirmDelete(null);
        void actions.setFishReference(voices.find(({ id }) => String(id) === event.target.value));
      }} />
    <div className="field">
      <div className="fish-reference-actions">
        <Button type="button" disabled={locked} aria-describedby="fishReferenceHelp" onClick={() => recordingInput.current?.click()}>
          <Icon name="file" />{reference?.status === "ready" ? "Choose another recording" : "Choose reference recording"}
        </Button>
        {reference?.status === "ready" && <small className="field-help">{reference.recording.name}</small>}
      </div>
      <input ref={recordingInput} id="fishReferenceAudio" type="file" accept=".wav,.mp3,audio/wav,audio/mpeg" hidden disabled={locked}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) {
            setName("");
            setConfirmDelete(null);
            void actions.setFishReference(file);
          }
          event.currentTarget.value = "";
        }} />
      <small id="fishReferenceHelp" className="field-help">Choose a short, clear WAV or MP3 up to {FISH_REFERENCE_MAX_MIB} MiB. Use a voice you have permission to clone. OpenRouter and Fish Audio receive the recording with each narration segment.</small>
      {reference?.status === "reading" && <small role="status">Reading reference recording…</small>}
      {reference?.status === "invalid" && <small role="alert">{reference.error}</small>}
    </div>
    {reference?.status === "ready" && (!savedVoice || reference.reference.transcript) && <div className="field">
      <label className="field-label" htmlFor="fishReferenceTranscript">Reference transcript{!savedVoice && <> <em>Optional</em></>}</label>
      <textarea id="fishReferenceTranscript" rows={3} disabled={locked} readOnly={Boolean(savedVoice)} maxLength={FISH_REFERENCE_MAX_TRANSCRIPT_CHARS}
        value={reference.reference.transcript || ""} onChange={(event) => actions.setFishReferenceTranscript(event.target.value)} />
    </div>}
    {reference?.status === "ready" && !savedVoice && <div className="voice-inline-editor">
      <label htmlFor="fishVoiceName">Voice name</label>
      <input id="fishVoiceName" type="text" value={name} onChange={(event) => setName(event.target.value)} disabled={locked} />
      <Button type="button" className="primary" disabled={locked || operation === "loading" || !name.trim()} onClick={() => void saveVoice()}>
        {operation === "saving" ? "Saving voice…" : "Save voice"}
      </Button>
    </div>}
    {libraryError && <small role="alert">{libraryError}</small>}
    {reference && <div className="fish-reference-actions">
      <Button type="button" disabled={locked} onClick={() => { setConfirmDelete(null); void actions.setFishReference(); }}>Remove reference</Button>
      {canDelete && confirmDelete !== savedVoice.id && <Button type="button" className="danger-button" disabled={locked} onClick={() => setConfirmDelete(savedVoice.id)}>Delete saved voice</Button>}
    </div>}
    {savedVoice && confirmDelete === savedVoice.id && <div className="voice-delete-confirm">
      <strong>Delete “{savedVoice.name}” from this browser?</strong>
      <div className="voice-inline-actions">
        <Button type="button" disabled={locked} onClick={() => setConfirmDelete(null)}>Cancel</Button>
        <Button type="button" className="danger-button-solid" disabled={locked} onClick={() => void deleteVoice()}>
          {operation === "deleting" ? "Deleting voice…" : "Delete voice"}
        </Button>
      </div>
    </div>}
  </Disclosure>;
}
