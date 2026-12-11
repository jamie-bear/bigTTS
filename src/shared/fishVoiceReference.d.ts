export const FISH_REFERENCE_MAX_MIB: number;
export const FISH_REFERENCE_MAX_BYTES: number;
export const FISH_REFERENCE_MAX_TRANSCRIPT_CHARS: number;

export interface FishVoiceReference {
  audio: string;
  format: "wav" | "mp3";
  transcript?: string;
}

export function supportsFishVoiceCloning(model: string): boolean;
