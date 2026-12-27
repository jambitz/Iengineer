import {
  joinAudioClips,
  RADIO_CLOSE_CLIP_ID,
  RADIO_OPEN_CLIP_ID,
  RADIO_STATIC_CLIP_ID,
  mixAudioBed,
  type AudioClip,
} from "./audio-assets";
import type { AudioOutput } from "./audio-output";
import { PriorityCallQueue, type Call, type PriorityCallQueueOptions } from "./priority-queue";

interface ActiveCall<State> {
  call: Call<State>;
  controller: AbortController;
}

export type VoiceTimingStage = "created" | "enqueued" | "dequeued" | "output-write-start";

export interface VoiceTimingEvent {
  callId: string;
  stage: VoiceTimingStage;
  timestampMs: number;
}

export interface RadioQueueOptions extends PriorityCallQueueOptions {
  now?: () => number;
  onTiming?: (event: VoiceTimingEvent) => void;
}

export class RadioQueue<State = unknown> {
  private readonly calls: PriorityCallQueue<State>;
  private activeCall: ActiveCall<State> | undefined;
  private readonly now: () => number;

  constructor(
    private readonly output: AudioOutput,
    private readonly clips: ReadonlyMap<string, AudioClip>,
    private readonly options: RadioQueueOptions = {},
  ) {
    this.calls = new PriorityCallQueue(options);
    this.now = options.now ?? (() => performance.now());
  }

  enqueue(call: Call<State>, state: State): boolean {
    this.options.onTiming?.({
      callId: call.id,
      stage: "created",
      timestampMs: call.createdAt,
    });
    if (!call.isStillValid(state)) {
      return false;
    }
    const accepted = this.calls.enqueue(call);
    if (accepted) {
      this.reportTiming(call.id, "enqueued");
    }
    if (accepted && call.priority === 1 && this.activeCall !== undefined) {
      if (this.activeCall.call.priority > 1) {
        this.activeCall.controller.abort();
      }
    }
    return accepted;
  }

  async playNext(state: State, now = this.now()): Promise<boolean> {
    if (this.activeCall !== undefined) {
      throw new Error("a radio call is already playing");
    }
    const call = this.calls.takeNext(state, now);
    if (call === undefined) {
      return false;
    }
    this.reportTiming(call.id, "dequeued");

    const clipIds = [
      ...(call.priority === 1 ? [] : [RADIO_OPEN_CLIP_ID]),
      ...call.phraseIds,
      RADIO_CLOSE_CLIP_ID,
    ];
    const callClips = clipIds.map((id) => {
      const clip = this.clips.get(id);
      if (clip === undefined) {
        throw new Error(`missing voice clip: ${id}`);
      }
      return clip;
    });
    let transmission = joinAudioClips(callClips);
    const staticBed = this.clips.get(RADIO_STATIC_CLIP_ID);
    if (staticBed !== undefined) {
      const channelCount = transmission.channelCount ?? 1;
      const openingFrames =
        call.priority === 1
          ? 0
          : (callClips[0]?.samples.length ?? 0) / channelCount;
      const closingFrames =
        (callClips.at(-1)?.samples.length ?? 0) / channelCount;
      const transmissionFrames = transmission.samples.length / channelCount;
      transmission = mixAudioBed(
        transmission,
        staticBed,
        openingFrames,
        transmissionFrames - closingFrames,
      );
    }
    const controller = new AbortController();
    this.activeCall = { call, controller };
    try {
      await this.output.play(transmission, controller.signal, () => {
        this.reportTiming(call.id, "output-write-start");
      });
    } catch (error) {
      if (error !== controller.signal.reason) {
        throw error;
      }
    } finally {
      this.activeCall = undefined;
    }
    return true;
  }

  private reportTiming(callId: string, stage: VoiceTimingStage): void {
    this.options.onTiming?.({ callId, stage, timestampMs: this.now() });
  }
}
