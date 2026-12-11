const CLONE_MODELS = new Set([
  "fish-audio/s2.1-pro",
  "fish-audio/s2.1-pro-free:free",
  "fish-audio/s3-pro:free"
]);

export const FISH_REFERENCE_MAX_MIB = 15;
export const FISH_REFERENCE_MAX_BYTES = FISH_REFERENCE_MAX_MIB * 1024 * 1024;
export const FISH_REFERENCE_MAX_TRANSCRIPT_CHARS = 10_000;

export function supportsFishVoiceCloning(model) {
  return CLONE_MODELS.has(model);
}
