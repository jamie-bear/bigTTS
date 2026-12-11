import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import type { NarrationOptions } from "../../src/client/types/contracts";

const s2 = "fish-audio/s2.1-pro";
const s3 = "fish-audio/s3-pro:free";
const gemini = "google/gemini-3.8-flash-tts";
const recording = readFileSync(new URL("../fixtures/segment-tone.mp3", import.meta.url));

async function openFishApp(page: Page, submitted: NarrationOptions[]) {
  await page.route("**/api/google-oauth/status", (route) => route.fulfill({ json: { configured: false, connected: false } }));
  await page.route("**/api/provider/balance", (route) => route.fulfill({ json: { available: false } }));
  await page.route("**/api/openrouter/models", (route) => route.fulfill({ json: { models: [
    { id: s2, name: "Fish Audio: S2.1 Pro", voices: [{ value: "", label: "Provider default" }] },
    { id: s3, name: "Fish Audio: S3 Pro (free)", voices: [{ value: "", label: "Provider default" }] },
    { id: gemini, name: "Gemini", voices: [{ value: "Kore", label: "Kore" }] }
  ] } }));
  await page.routeWebSocket(/\/stream$/, (socket) => socket.onMessage((message) => {
    const command = JSON.parse(String(message));
    if (command.type === "start") {
      submitted.push(command.options);
      socket.send(JSON.stringify({ type: "complete" }));
    }
  }));
  await page.goto("/");
  await page.getByLabel("OpenRouter API key").fill("test-key");
  await expect(page.getByLabel("OpenRouter model")).toHaveValue(s2);
  await page.getByText("Voice cloning", { exact: true }).click();
}

test("uses a Fish Audio reference across supported models and clears it for other models", async ({ page }) => {
  const submitted: NarrationOptions[] = [];
  await openFishApp(page, submitted);
  const model = page.getByLabel("OpenRouter model");
  const input = page.locator("#fishReferenceAudio");
  const start = page.getByRole("button", { name: "Start narration" });
  await input.setInputFiles({ name: "sample.txt", mimeType: "text/plain", buffer: Buffer.from("text") });
  await expect(page.getByRole("alert")).toHaveText("Choose a WAV or MP3 reference recording.");
  await expect(start).toBeDisabled();

  await input.setInputFiles({ name: "sample.mp3", mimeType: "audio/mpeg", buffer: recording });
  const transcript = page.getByLabel(/Reference transcript/);
  await transcript.fill("Reference speech.");
  await expect(page.getByLabel("Voice", { exact: true })).toBeDisabled();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await model.selectOption(s3);
  await expect(transcript).toHaveValue("Reference speech.");
  await page.getByLabel("Book or chapter text").fill("Read this sentence.");
  await start.click();
  await expect.poll(() => submitted.at(-1)).toMatchObject({
    model: s3,
    fishVoiceReference: { format: "mp3", audio: recording.toString("base64"), transcript: "Reference speech." }
  });
  await expect(start).toBeEnabled();

  await model.selectOption(gemini);
  await expect(page.getByText("Voice cloning", { exact: true })).toHaveCount(0);
  await start.click();
  await expect.poll(() => submitted.length).toBe(2);
  expect(submitted[1].fishVoiceReference).toBeUndefined();
  await expect(start).toBeEnabled();

  await model.selectOption(s2);
  await page.getByText("Voice cloning", { exact: true }).click();
  await expect(transcript).toHaveCount(0);
  await expect(page.getByLabel("Voice", { exact: true })).toBeEnabled();
  await input.setInputFiles({ name: "sample.mp3", mimeType: "audio/mpeg", buffer: recording });
  await expect(transcript).toBeVisible();
  await page.getByRole("button", { name: "Remove reference" }).click();
  await expect(transcript).toHaveCount(0);
  await expect(page.getByLabel("Voice", { exact: true })).toBeEnabled();
});

test("reuses a named Fish Audio recording and transcript after reopening bigTTS", async ({ page, context }) => {
  const submitted: NarrationOptions[] = [];
  await openFishApp(page, submitted);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose reference recording" }).click();
  await (await chooser).setFiles({ name: "sample.mp3", mimeType: "audio/mpeg", buffer: recording });
  await page.getByLabel(/Reference transcript/).fill("This is my narrator.");
  await page.getByLabel("Voice name").fill("  Evening narrator  ");
  await page.getByRole("button", { name: "Save voice", exact: true }).click();
  await expect(page.getByLabel("Saved voice").locator("option:checked")).toHaveText("Evening narrator");
  expect(submitted).toHaveLength(0);

  await page.close();
  const reopened = await context.newPage();
  await openFishApp(reopened, submitted);
  const savedVoice = reopened.getByLabel("Saved voice");
  await expect(savedVoice.getByRole("option", { name: "Evening narrator" })).toHaveCount(1);
  await savedVoice.selectOption({ label: "Evening narrator" });
  await expect(reopened.locator("#fishReferenceAudio")).toHaveValue("");
  await expect(reopened.getByLabel("Reference transcript")).toHaveValue("This is my narrator.");
  await reopened.getByLabel("OpenRouter model").selectOption(s3);
  await reopened.getByLabel("Book or chapter text").fill("Read this with the saved voice.");
  await reopened.getByRole("button", { name: "Start narration" }).click();
  await expect.poll(() => submitted.at(-1)).toMatchObject({
    model: s3,
    fishVoiceReference: { format: "mp3", audio: recording.toString("base64"), transcript: "This is my narrator." }
  });

  await reopened.getByRole("button", { name: "Remove reference" }).click();
  await expect(savedVoice).toHaveValue("");
  await savedVoice.selectOption({ label: "Evening narrator" });
  await expect(reopened.getByLabel("Reference transcript")).toHaveValue("This is my narrator.");
  await reopened.getByRole("button", { name: "Delete saved voice" }).click();
  await reopened.getByRole("button", { name: "Delete voice", exact: true }).click();
  await expect(savedVoice.getByRole("option", { name: "Evening narrator" })).toHaveCount(0);
  await expect(reopened.getByLabel("Voice", { exact: true })).toBeEnabled();

  await reopened.reload();
  await reopened.getByLabel("OpenRouter API key").fill("test-key");
  await reopened.getByText("Voice cloning", { exact: true }).click();
  await expect(savedVoice).toContainText("No saved voices yet");
});
