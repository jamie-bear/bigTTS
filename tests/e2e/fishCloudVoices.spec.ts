import { readFileSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import type { FishCloudVoice, StartNarrationCommand } from "../../src/client/types/contracts";

const recording = readFileSync(new URL("../fixtures/segment-tone.mp3", import.meta.url));

async function openFishProvider(page: Page, key: string) {
  await page.route("**/api/google-oauth/status", (route) => route.fulfill({ json: { configured: false, connected: false } }));
  await page.goto("/");
  await page.getByLabel("Provider", { exact: true }).selectOption("fish");
  await page.getByLabel("Fish Audio API key").fill(key);
  await page.getByText("Cloud voice library", { exact: true }).click();
}

test("creates a private cloud voice, reuses it after reopening, renames, and confirms deletion", async ({ page, context }) => {
  const workspaceVoices = new Map<string, FishCloudVoice>();
  const startCommands: StartNarrationCommand[] = [];
  const deletions: string[] = [];
  let creation: { audio: string; filename: string; name: string; transcript: string } | undefined;
  const voiceId = "cloud-narrator";
  let firstList = true;
  let releaseFirstList!: () => void;
  const delayedList = new Promise<void>((resolve) => { releaseFirstList = resolve; });

  await context.route("**/api/fish/voices", async (route) => {
    expect(route.request().postDataJSON()).toEqual({ apiKey: "fish-test-key" });
    if (firstList) {
      firstList = false;
      await delayedList;
    }
    return route.fulfill({ json: { voices: [...workspaceVoices.values()] } });
  });
  await context.route("**/api/fish/voices/*", async (route) => {
    const body = route.request().postDataJSON();
    expect(body.apiKey).toBe("fish-test-key");
    const operation = new URL(route.request().url()).pathname.split("/").at(-1);
    if (operation === "create") {
      creation = body;
      const voice = { id: voiceId, name: body.name, status: "training" } as const;
      workspaceVoices.set(voiceId, voice);
      return route.fulfill({ status: 201, json: { voice } });
    }
    expect(body.voiceId).toBe(voiceId);
    const voice = workspaceVoices.get(voiceId)!;
    if (operation === "status") {
      const trained = { ...voice, status: "trained" } as const;
      workspaceVoices.set(voiceId, trained);
      return route.fulfill({ json: { voice: trained } });
    }
    if (operation === "rename") {
      workspaceVoices.set(voiceId, { ...voice, name: body.name });
      return route.fulfill({ json: { voice: { id: voiceId, name: body.name } } });
    }
    expect(operation).toBe("delete");
    deletions.push(body.voiceId);
    workspaceVoices.delete(body.voiceId);
    return route.fulfill({ json: { ok: true } });
  });
  await context.routeWebSocket(/\/stream$/, (ws) => ws.onMessage((message) => {
    const command = JSON.parse(String(message));
    if (command.type === "start") {
      startCommands.push(command);
      ws.send(JSON.stringify({ type: "complete" }));
    }
  }));

  try {
    await openFishProvider(page, "fish-test-key");
    const model = page.getByLabel("Fish Audio speech model");
    await expect(model).toHaveValue("drama-3");
    await expect(model.locator("option")).toHaveCount(7);
    await expect(page.getByRole("button", { name: "Refreshing…" })).toBeVisible();
    await page.getByRole("button", { name: "Create voice", exact: true }).click();
    await page.getByLabel("Voice name", { exact: true }).fill("  My narrator  ");
    await page.getByLabel("Reference recording").setInputFiles({ name: "narrator.mp3", mimeType: "audio/mpeg", buffer: recording });
    const transcript = page.getByLabel(/Reference transcript/);
    await transcript.fill("The sample transcript.");
    await expect(transcript).toHaveValue("The sample transcript.");
    await expect(page.getByRole("button", { name: "Save private voice" })).toBeDisabled();
  } finally {
    releaseFirstList();
  }
  await page.getByRole("button", { name: "Save private voice" }).click();
  const picker = page.getByLabel("Voice", { exact: true });
  const start = page.getByRole("button", { name: "Start narration" });
  await expect(picker.locator("option:checked")).toHaveText("My narrator — training");
  await expect(start).toBeDisabled();
  expect(creation?.audio === recording.toString("base64")).toBe(true);
  expect(creation?.filename).toBe("narrator.mp3");
  expect(creation?.name).toBe("My narrator");
  expect(creation?.transcript).toBe("The sample transcript.");
  expect(startCommands).toHaveLength(0);
  await expect(picker.locator("option:checked")).toHaveText("My narrator", { timeout: 12_000 });
  await expect(start).toBeEnabled();

  await page.close();
  const reopened = await context.newPage();
  await openFishProvider(reopened, "fish-test-key");
  const reopenedPicker = reopened.getByLabel("Voice", { exact: true });
  await reopenedPicker.selectOption({ label: "My narrator" });
  await reopened.getByLabel("Fish Audio speech model").selectOption("s3-pro-free");
  await expect(reopenedPicker).toHaveValue(voiceId);
  await reopened.getByLabel("Book or chapter text").fill("Speak with my cloud voice.");
  await reopened.getByRole("button", { name: "Start narration" }).click();
  await expect.poll(() => startCommands[0]?.options).toMatchObject({ provider: "fish", model: "s3-pro-free", voice: voiceId });
  expect(startCommands[0].options).not.toHaveProperty("fishVoiceReference");
  expect(startCommands[0].apiKey).toBe("fish-test-key");

  await reopened.getByRole("button", { name: "Rename", exact: true }).click();
  await reopened.getByLabel("New voice name").fill("Evening narrator");
  await reopened.getByRole("button", { name: "Save name", exact: true }).click();
  await expect(reopenedPicker.locator("option:checked")).toHaveText("Evening narrator");
  await reopened.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(reopened.getByText("Permanently delete “Evening narrator” from Fish Audio?")).toBeVisible();
  expect(deletions).toHaveLength(0);
  await reopened.getByRole("button", { name: "Delete cloud voice", exact: true }).click();
  await expect(reopenedPicker.getByRole("option", { name: "Evening narrator" })).toHaveCount(0);
  await expect(reopenedPicker).toHaveValue("");
  expect(deletions).toEqual([voiceId]);
});

test("clears the previous Fish Audio selection and discards stale library results after a key change", async ({ page }) => {
  const oldVoice = { id: "old", name: "Old workspace voice", status: "trained" };
  const newVoice = { id: "new", name: "New workspace voice", status: "trained" };
  let oldLoads = 0;
  let releaseStale!: () => void;
  const staleResponse = new Promise<void>((resolve) => { releaseStale = resolve; });
  await page.route("**/api/fish/voices", async (route) => {
    const { apiKey } = route.request().postDataJSON();
    if (apiKey === "old-fish-key") {
      if (++oldLoads > 1) await staleResponse;
      await route.fulfill({ json: { voices: [oldVoice] } }).catch(() => {});
    } else {
      await route.fulfill({ json: { voices: [newVoice] } });
    }
  });

  try {
    await openFishProvider(page, "old-fish-key");
    const picker = page.getByLabel("Voice", { exact: true });
    await picker.selectOption(oldVoice.id);
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect.poll(() => oldLoads).toBe(2);
    await page.getByLabel("Fish Audio API key").fill("new-fish-key");
    await expect(picker.getByRole("option", { name: oldVoice.name })).toHaveCount(0);
    await expect(picker.getByRole("option", { name: newVoice.name })).toHaveCount(1);
    releaseStale();
    await expect(picker).toHaveValue("");
    await expect(picker.getByRole("option", { name: oldVoice.name })).toHaveCount(0);
  } finally {
    releaseStale();
  }
});

test("loads each voice's saved Drama 3 instructions in a separate browser session", async ({ page, context, browser, baseURL, viewport, isMobile }) => {
  const submitted: StartNarrationCommand[] = [];
  const voices: FishCloudVoice[] = [
    { id: "narrator", name: "Narrator", status: "trained" },
    { id: "reader", name: "Reader", status: "trained" }
  ];
  let finishNarration: (() => void) | undefined;
  let rejectFirstSave = true;
  async function mockCloud(session: BrowserContext) {
    await session.route("**/api/fish/voices", (route) => route.fulfill({ json: { voices } }));
    await session.route("**/api/fish/voices/instructions", (route) => {
      const { apiKey, voiceId, instructions } = route.request().postDataJSON();
      const voice = voices.find(({ id }) => id === voiceId);
      expect(apiKey).toBe("fish-test-key");
      if (rejectFirstSave) {
        rejectFirstSave = false;
        return route.fulfill({ status: 502, json: { error: "Fish Audio: try again", details: { status: 429 } } });
      }
      if (!voice) return route.fulfill({ status: 404 });
      voice.drama3Instructions = instructions;
      return route.fulfill({ json: { voice } });
    });
    await session.routeWebSocket(/\/stream$/, (ws) => ws.onMessage((message) => {
      const command = JSON.parse(String(message));
      if (command.type === "start") {
        submitted.push(command);
        finishNarration = () => ws.send(JSON.stringify({ type: "complete" }));
      }
    }));
  }
  const narratorCue = "Warm, unhurried, with quiet suspense";
  await context.addInitScript((cue) => localStorage.setItem("fishVoiceInstructions:voice:narrator", cue), narratorCue);
  await mockCloud(context);

  await openFishProvider(page, "fish-test-key");
  const instructions = page.getByRole("textbox", { name: /Voice instructions/ });
  const picker = page.getByLabel("Fish Audio speech model");
  const voice = page.getByLabel("Voice", { exact: true });
  const source = page.getByLabel("Book or chapter text");
  const start = page.getByRole("button", { name: "Start narration" });
  const save = page.getByRole("button", { name: "Save to Fish Audio" });
  const saved = page.getByText("Saved to Fish Audio", { exact: true });
  await instructions.fill("Neutral and steady");
  await expect(save).toHaveCount(0);
  await voice.selectOption("narrator");
  await expect(instructions).toHaveValue(narratorCue);
  await save.click();
  await expect(page.getByText("Fish Audio: try again")).toBeVisible();
  await expect(instructions).toHaveValue(narratorCue);
  await save.click();
  await expect(saved).toBeVisible();
  await voice.selectOption("reader");
  await expect(instructions).toHaveValue("");
  await instructions.fill("Bright and brisk");
  await save.click();
  await expect(saved).toBeVisible();
  await voice.selectOption("narrator");
  await expect(instructions).toHaveValue(narratorCue);
  await picker.selectOption("s3-pro-free");
  await expect(instructions).toHaveCount(0);
  await source.fill("Speak with my cloud voice.");
  await start.click();
  await expect.poll(() => submitted.length).toBe(1);
  expect(submitted[0].options).not.toHaveProperty("fishVoiceInstructions");
  finishNarration?.();
  await expect(start).toBeEnabled();

  const secondSession = await browser.newContext({ baseURL, viewport, isMobile });
  try {
    await mockCloud(secondSession);
    const reopened = await secondSession.newPage();
    await openFishProvider(reopened, "fish-test-key");
    const reopenedInstructions = reopened.getByRole("textbox", { name: /Voice instructions/ });
    const reopenedVoice = reopened.getByLabel("Voice", { exact: true });
    await expect(reopenedInstructions).toHaveValue("");
    await reopenedVoice.selectOption("reader");
    await expect(reopenedInstructions).toHaveValue("Bright and brisk");
    await reopenedVoice.selectOption("narrator");
    await expect(reopenedInstructions).toHaveValue(narratorCue);
    await reopened.getByLabel("Book or chapter text").fill("[whisper] Leave the light on.");
    await reopened.getByRole("button", { name: "Start narration" }).click();
    await expect.poll(() => submitted.at(-1)).toMatchObject({
      text: "[whisper] Leave the light on.",
      options: { model: "drama-3", voice: "narrator", fishVoiceInstructions: narratorCue }
    });
    await expect(reopenedInstructions).toBeDisabled();
    finishNarration?.();
    await expect(reopenedInstructions).toBeEnabled();
    await reopenedInstructions.fill("");
    await reopened.getByRole("button", { name: "Save to Fish Audio" }).click();
    await expect(reopened.getByText("Saved to Fish Audio", { exact: true })).toBeVisible();
    expect(voices[0].drama3Instructions).toBe("");

    await picker.selectOption("drama-3");
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(instructions).toHaveValue("");
  } finally {
    await secondSession.close();
  }
});
