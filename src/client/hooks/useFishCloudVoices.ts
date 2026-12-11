import { useCallback, useEffect, useRef, useState } from "react";
import { FISH_AUDIO_MAX_RECORDING_BYTES } from "../../shared/fishAudioModels.js";
import { api, fileToBase64 } from "../services/apiClient";
import { migrateFishVoiceInstructions, readFishVoiceInstructions, removeFishVoiceInstructions, writeFishVoiceInstructions } from "../services/storage";
import type { FishCloudVoice, ProviderErrorDetails } from "../types/contracts";

const POLL_INTERVAL = 5_000;
const POLL_LIMIT = 5 * 60_000;
type WriteOperation = "creating" | "renaming" | "deleting" | "savingInstructions";
type Change = { voice: FishCloudVoice } | { renamed: Pick<FishCloudVoice, "id" | "name"> }
  | { instructions: Pick<FishCloudVoice, "id" | "drama3Instructions"> } | { deleted: string };

interface Account {
  id: number;
  apiKey: string;
  abort: AbortController;
  busy: boolean;
  revision: number;
  timers: Map<string, number>;
  watched: Set<string>;
}

interface Library {
  account: Account | null;
  voices: FishCloudVoice[];
  selectedId: string;
  operation: "loading" | WriteOperation | null;
  error: string;
  instructionError: string;
  instructionDrafts: ReadonlyMap<string, string>;
  needsRefresh: boolean;
}

const EMPTY: Library = {
  account: null, voices: [], selectedId: "", operation: null, error: "",
  instructionError: "", instructionDrafts: new Map(), needsRefresh: false
};

const isTraining = (voice: FishCloudVoice) => voice.status === "created" || voice.status === "training";
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function stopPolling(account: Account, voiceId: string) {
  window.clearTimeout(account.timers.get(voiceId));
  account.timers.delete(voiceId);
}

export function useFishCloudVoices(apiKey: string) {
  const [library, setLibrary] = useState<Library>(EMPTY);
  const [defaultDraft, setDefaultDraft] = useState<string>();
  const accountRef = useRef<Account | null>(null);
  const nextAccountId = useRef(0);
  useEffect(migrateFishVoiceInstructions, []);

  const update = useCallback((account: Account, change: (current: Library) => Library) => {
    setLibrary((current) => current.account === account && !account.abort.signal.aborted ? change(current) : current);
  }, []);

  const watchTraining = useCallback((account: Account, voice: FishCloudVoice) => {
    if (!isTraining(voice) || account.watched.has(voice.id) || account.abort.signal.aborted) return;
    account.watched.add(voice.id);
    const deadline = Date.now() + POLL_LIMIT;

    function schedule() {
      if (account.abort.signal.aborted || Date.now() + POLL_INTERVAL > deadline) {
        stopPolling(account, voice.id);
        return;
      }
      account.timers.set(voice.id, window.setTimeout(() => void poll(), POLL_INTERVAL));
    }

    async function poll() {
      if (account.abort.signal.aborted || !account.timers.has(voice.id) || Date.now() > deadline) {
        stopPolling(account, voice.id);
        return;
      }
      if (!account.busy) {
        const revision = account.revision;
        try {
          const { voice: latest } = await api.fishVoiceStatus(account.apiKey, voice.id, account.abort.signal);
          if (!account.timers.has(voice.id)) return;
          if (account.revision === revision && latest.id === voice.id) {
            update(account, (current) => ({
              ...current,
              voices: current.voices.map((item) => item.id === voice.id ? { ...item, status: latest.status } : item)
            }));
            if (!isTraining(latest)) {
              stopPolling(account, voice.id);
              return;
            }
          }
        } catch {
          // A failed status read does not mean that cloud training failed.
        }
      }
      if (account.timers.has(voice.id)) schedule();
    }

    schedule();
  }, [update]);

  const load = useCallback(async (account: Account) => {
    if (account.busy || account.abort.signal.aborted) return;
    account.busy = true;
    account.revision += 1;
    update(account, (current) => ({ ...current, operation: "loading", error: "", instructionError: "" }));
    try {
      const { voices } = await api.fishVoices(account.apiKey, account.abort.signal);
      update(account, (current) => ({ ...current, voices, needsRefresh: false }));
      for (const id of account.timers.keys()) {
        if (!voices.some((voice) => voice.id === id && isTraining(voice))) stopPolling(account, id);
      }
      for (const voice of voices) watchTraining(account, voice);
    } catch (error) {
      update(account, (current) => ({ ...current, error: `Could not load Fish Audio voices. ${message(error)}` }));
    } finally {
      account.busy = false;
      update(account, (current) => ({ ...current, operation: null }));
    }
  }, [update, watchTraining]);

  useEffect(() => {
    if (!apiKey) {
      accountRef.current = null;
      setLibrary(EMPTY);
      return;
    }
    const account: Account = {
      id: ++nextAccountId.current, apiKey, abort: new AbortController(),
      busy: false, revision: 0, timers: new Map(), watched: new Set()
    };
    accountRef.current = account;
    setLibrary({ ...EMPTY, account });
    const initial = window.setTimeout(() => void load(account), 450);
    return () => {
      account.abort.abort();
      window.clearTimeout(initial);
      for (const id of account.timers.keys()) stopPolling(account, id);
    };
  }, [apiKey, load]);

  const current = apiKey && library.account?.apiKey === apiKey ? library : EMPTY;
  const account = current.account;
  const selectedVoice = current.voices.find(({ id }) => id === current.selectedId);
  const selectedUnavailable = Boolean(current.selectedId && selectedVoice?.status !== "trained");
  const writing = current.operation !== null && current.operation !== "loading";
  const savedInstructions = selectedVoice?.drama3Instructions;
  const browserInstructions = savedInstructions === undefined ? readFishVoiceInstructions(current.selectedId) : "";
  const voiceInstructions = (current.selectedId ? current.instructionDrafts.get(current.selectedId) ?? savedInstructions : defaultDraft)
    ?? browserInstructions;
  const instructionsDirty = Boolean(selectedVoice && (browserInstructions || voiceInstructions.trim() !== (savedInstructions ?? "")));

  async function write(operation: WriteOperation, send: (account: Account) => Promise<Change>) {
    if (!account || accountRef.current !== account || account.busy || current.needsRefresh || account.abort.signal.aborted) return false;
    account.busy = true;
    account.revision += 1;
    update(account, (state) => ({ ...state, operation, error: "", instructionError: "" }));
    try {
      const change = await send(account);
      if ("deleted" in change) {
        stopPolling(account, change.deleted);
        removeFishVoiceInstructions(change.deleted);
        update(account, (state) => {
          const instructionDrafts = new Map(state.instructionDrafts);
          instructionDrafts.delete(change.deleted);
          return { ...state, instructionDrafts,
            selectedId: state.selectedId === change.deleted ? "" : state.selectedId,
            voices: state.voices.filter(({ id }) => id !== change.deleted) };
        });
      } else if ("renamed" in change) {
        update(account, (state) => ({
          ...state,
          voices: state.voices.map((voice) => voice.id === change.renamed.id ? { ...voice, name: change.renamed.name } : voice)
        }));
      } else if ("instructions" in change) {
        removeFishVoiceInstructions(change.instructions.id);
        update(account, (state) => {
          const instructionDrafts = new Map(state.instructionDrafts);
          instructionDrafts.delete(change.instructions.id);
          return { ...state, instructionDrafts,
            voices: state.voices.map((voice) => voice.id === change.instructions.id ? { ...voice, ...change.instructions } : voice) };
        });
      } else {
        const voice = change.voice;
        update(account, (state) => ({
          ...state,
          selectedId: voice.id,
          voices: [...state.voices.filter(({ id }) => id !== voice.id), voice]
        }));
        watchTraining(account, voice);
      }
      return !account.abort.signal.aborted;
    } catch (error) {
      const failure = error as { details?: ProviderErrorDetails; httpStatus?: number };
      const status = failure.details?.status ?? failure.httpStatus;
      const needsRefresh = !status || status >= 500;
      const errorMessage = `${message(error)}${needsRefresh ? " Refresh the cloud voice library before trying again." : ""}`;
      update(account, (state) => ({
        ...state, needsRefresh,
        ...(operation === "savingInstructions" ? { instructionError: errorMessage } : { error: errorMessage })
      }));
      return false;
    } finally {
      account.busy = false;
      update(account, (state) => ({ ...state, operation: null }));
    }
  }

  return {
    voices: current.voices, selectedId: current.selectedId, operation: current.operation,
    needsRefresh: current.needsRefresh, error: current.error,
    scope: account?.id ?? 0,
    selectedVoice, selectedUnavailable, writing,
    voiceInstructions, instructionsDirty, instructionsSaved: savedInstructions !== undefined, instructionError: current.instructionError,
    defaultInstructionsUnsaved: defaultDraft !== undefined,
    setVoiceInstructions: (value: string) => {
      if (!current.selectedId) {
        setDefaultDraft(writeFishVoiceInstructions("", value) ? undefined : value);
      } else if (account && selectedVoice && !account.busy) {
        update(account, (state) => ({ ...state, instructionError: "",
          instructionDrafts: new Map(state.instructionDrafts).set(selectedVoice.id, value) }));
      }
    },
    saveVoiceInstructions: () => selectedVoice && instructionsDirty && write("savingInstructions", async ({ apiKey, abort }) => {
      const { voice } = await api.saveFishVoiceInstructions(apiKey, selectedVoice.id, voiceInstructions, abort.signal);
      return { instructions: { id: voice.id, drama3Instructions: voice.drama3Instructions } };
    }),
    refresh: () => account ? load(account) : Promise.resolve(),
    select: (selectedId: string) => {
      if (account) update(account, (state) => ({ ...state, selectedId, instructionError: "" }));
    },
    create: (name: string, file: File, transcript: string) => write("creating", async ({ apiKey, abort }) => {
      if (!file.size || file.size > FISH_AUDIO_MAX_RECORDING_BYTES) {
        throw Object.assign(new Error("Choose a nonempty recording of 20 MiB or less."), { httpStatus: 400 });
      }
      const audio = await fileToBase64(file);
      return api.createFishVoice(apiKey, { name, filename: file.name, audio, transcript }, abort.signal);
    }),
    rename: (voiceId: string, name: string) => write("renaming", async ({ apiKey, abort }) => {
      const { voice } = await api.renameFishVoice(apiKey, voiceId, name, abort.signal);
      return { renamed: voice };
    }),
    remove: (voiceId: string) => write("deleting", async ({ apiKey, abort }) => {
      await api.deleteFishVoice(apiKey, voiceId, abort.signal);
      return { deleted: voiceId };
    })
  };
}
