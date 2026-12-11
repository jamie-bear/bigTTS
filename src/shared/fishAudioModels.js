export const FISH_AUDIO_DRAMA_3_MODEL = "drama-3";
export const FISH_AUDIO_DEFAULT_MODEL = FISH_AUDIO_DRAMA_3_MODEL;
export const FISH_AUDIO_MAX_RECORDING_BYTES = 20 * 1024 * 1024;

export const FISH_AUDIO_MODELS = [
  { value: FISH_AUDIO_DEFAULT_MODEL, label: "Drama 3" },
  { value: "s3-pro-free", label: "S3 Pro Free" },
  { value: "s3-pro", label: "S3 Pro" },
  { value: "s2.1-pro-free", label: "S2.1 Pro Free" },
  { value: "s2.1-pro", label: "S2.1 Pro" },
  { value: "s2-pro", label: "S2 Pro" },
  { value: "s1", label: "S1 (legacy)" }
];

export function isFishAudioModel(value) {
  return FISH_AUDIO_MODELS.some((model) => model.value === value);
}
