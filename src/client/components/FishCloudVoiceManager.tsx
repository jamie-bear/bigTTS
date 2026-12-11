import { useState } from "react";
import type { useFishCloudVoices } from "../hooks/useFishCloudVoices";
import type { FishCloudVoice } from "../types/contracts";
import { Button, Disclosure } from "./ui/Controls";
import { Icon } from "./ui/Icon";

type Library = ReturnType<typeof useFishCloudVoices>;

const STATUS_LABEL: Record<FishCloudVoice["status"], string> = {
  created: "Training",
  training: "Training",
  trained: "Ready",
  failed: "Failed"
};

export function FishCloudVoiceManager({ library, sessionActive }: { library: Library; sessionActive: boolean }) {
  const [creating, setCreating] = useState(false);
  const connected = library.scope !== 0;
  const busy = library.operation !== null;
  const mutationsLocked = busy || sessionActive || library.needsRefresh;
  const fieldsLocked = sessionActive || library.writing;
  const selected = library.selectedVoice;

  return <Disclosure className="voice-tools-panel" summary={<><Icon name="user" />Cloud voice library</>}
    meta={connected ? `${library.voices.length} voice${library.voices.length === 1 ? "" : "s"}` : undefined} bodyClassName="voice-library fish-reference">
    {connected ? <>
      <div className="voice-library-toolbar">
        <small className="field-help">Choose a cloud voice from the Voice menu. New clones are private in your Fish Audio workspace.</small>
        <Button type="button" disabled={busy} onClick={() => void library.refresh()}>{library.operation === "loading" ? "Refreshing…" : "Refresh"}</Button>
      </div>
      {!creating && selected && <FishVoiceActions key={selected.id} voice={selected} library={library} locked={mutationsLocked} fieldsLocked={fieldsLocked} />}
      {!creating && <Button type="button" className="add-voice-button" disabled={fieldsLocked || library.needsRefresh} onClick={() => setCreating(true)}>Create voice</Button>}
      {creating && <FishVoiceCreate library={library} locked={mutationsLocked} fieldsLocked={fieldsLocked} onClose={() => setCreating(false)} />}
      {library.error && <small role="alert">{library.error}</small>}
    </> : <p className="voice-library-empty">Enter your Fish Audio API key to load or create cloud voices.</p>}
  </Disclosure>;
}

function FishVoiceCreate({ library, locked, fieldsLocked, onClose }: { library: Library; locked: boolean; fieldsLocked: boolean; onClose: () => void }) {
  const [name, setName] = useState("");
  const [recording, setRecording] = useState<File>();
  const [transcript, setTranscript] = useState("");

  return <div className="voice-create-panel">
    <div className="voice-clone-form">
      <label htmlFor="fishCloudVoiceName"><span>Voice name</span><input id="fishCloudVoiceName" type="text" value={name} disabled={fieldsLocked} onChange={(event) => setName(event.target.value)} /></label>
      <label htmlFor="fishCloudRecording"><span>Reference recording</span>
        <input id="fishCloudRecording" type="file" accept=".wav,.mp3,.m4a,.opus,audio/wav,audio/mpeg,audio/mp4,audio/ogg" disabled={fieldsLocked}
          aria-describedby="fishCloudRecordingHelp" onChange={(event) => setRecording(event.currentTarget.files?.[0])} />
      </label>
      <small id="fishCloudRecordingHelp" className="field-help">Choose a clear WAV, MP3, M4A, or Opus recording up to 20 MiB. Use a speaker whose permission you have and whose accent you want the clone to keep.</small>
      <label htmlFor="fishCloudTranscript"><span>Reference transcript <em>Optional</em></span>
        <textarea id="fishCloudTranscript" rows={3} value={transcript} disabled={fieldsLocked} onChange={(event) => setTranscript(event.target.value)} />
      </label>
    </div>
    <div className="voice-inline-actions">
      <Button type="button" disabled={library.writing} onClick={onClose}>Cancel</Button>
      <Button type="button" className="primary" disabled={locked || !recording || !name.trim()} onClick={async () => {
        if (recording && await library.create(name.trim(), recording, transcript)) onClose();
      }}>{library.operation === "creating" ? "Creating voice…" : "Save private voice"}</Button>
    </div>
  </div>;
}

function FishVoiceActions({ voice, library, locked, fieldsLocked }: { voice: FishCloudVoice; library: Library; locked: boolean; fieldsLocked: boolean }) {
  const [mode, setMode] = useState<"rename" | "delete" | null>(null);
  const [name, setName] = useState("");

  return <>
    <div className="selected-voice">
      <div className="selected-voice-copy" aria-live="polite">
        <strong>{voice.name}</strong>
        <small>{STATUS_LABEL[voice.status]}</small>
      </div>
      {!mode && <div className="voice-action-row">
        <Button type="button" disabled={locked} onClick={() => { setName(voice.name); setMode("rename"); }}>Rename</Button>
        <Button type="button" className="danger-button" disabled={locked} onClick={() => setMode("delete")}>Delete</Button>
      </div>}
    </div>
    {mode === "rename" && <div className="voice-inline-editor">
      <label htmlFor="fishCloudRename">New voice name</label>
      <input id="fishCloudRename" type="text" value={name} disabled={fieldsLocked} onChange={(event) => setName(event.target.value)} />
      <div className="voice-inline-actions">
        <Button type="button" disabled={library.writing} onClick={() => setMode(null)}>Cancel</Button>
        <Button type="button" className="primary" disabled={locked || !name.trim() || name.trim() === voice.name} onClick={async () => {
          if (await library.rename(voice.id, name.trim())) setMode(null);
        }}>{library.operation === "renaming" ? "Saving name…" : "Save name"}</Button>
      </div>
    </div>}
    {mode === "delete" && <div className="voice-delete-confirm">
      <strong>Permanently delete “{voice.name}” from Fish Audio?</strong>
      <div className="voice-inline-actions">
        <Button type="button" disabled={library.writing} onClick={() => setMode(null)}>Cancel</Button>
        <Button type="button" className="danger-button-solid" disabled={locked} onClick={async () => {
          if (await library.remove(voice.id)) setMode(null);
        }}>{library.operation === "deleting" ? "Deleting voice…" : "Delete cloud voice"}</Button>
      </div>
    </div>}
  </>;
}
