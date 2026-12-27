import type { AudioClip } from "./audio-assets";

export type { AudioClip } from "./audio-assets";

export interface AudioOutput {
  play(clip: AudioClip, signal: AbortSignal, onWriteStart?: () => void): Promise<void>;
  close(): Promise<void>;
}
