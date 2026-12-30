import { existsSync } from "node:fs";
import {
  LiveEngineerSession,
  type LiveAudioChunk,
  type LiveEngineerTurnResult,
} from "../agent/live-engineer";
import { createLiveRaceTools, type LiveRaceSnapshot } from "../agent/tools";
import type { Frame } from "../contracts";
import { RaceEventDetector, type EngineState, type RaceEvent } from "../engine";
import type { AudioClip, AudioOutputFormat } from "../voice/audio-assets";
import { createPttBeeps } from "../voice/ptt-beeps";
import { eventPrompt, ProactiveRadio } from "./proactive-radio";
import {
  AudifyAudioInput,
  createRtAudioInput,
  getAudioInputSampleRate,
  resolveAudioInputDeviceId,
} from "../voice/audify-input";
import type { AudifyAudioOutput } from "../voice/audify-output";
import { createLiveConnect } from "../voice/live-voice-generator";
import { openPreferredPttInput } from "../voice/ptt-binding";
import { PttController, type PttInput } from "../voice/ptt-input";
import type { RadioBeepPreset } from "../voice/radio-filter";
import type { SharedRadioArbiter } from "../voice/shared-radio-arbiter";
import {
  createStreamingRadioProcessor,
  type StreamingRadioProcessor,
} from "../voice/streaming-radio";
import type { SpotterValidationState } from "../voice/spotter-rules";

const DEFAULT_MODEL = "gemini-3.8-live";
const DEFAULT_VOICE = "Kore";
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_INPUT_SAMPLE_RATE_HZ = 24_000;

interface PushableQueue<T> extends AsyncIterable<T> {
  push(item: T): void;
  close(): void;
}

function createPushableQueue<T>(): PushableQueue<T> {
  const items: T[] = [];
  const waiters: Array<(result: IteratorResult<T>) => void> = [];
  let closed = false;

  return {
    push(item: T): void {
      if (closed) return;
      const waiter = waiters.shift();
      if (waiter !== undefined) {
        waiter({ value: item, done: false });
      } else {
        items.push(item);
      }
    },
    close(): void {
      if (closed) return;
      closed = true;
      while (waiters.length > 0) {
        waiters.shift()?.({ value: undefined, done: true });
      }
    },
    [Symbol.asyncIterator](): AsyncIterator<T> {
      return {
        next(): Promise<IteratorResult<T>> {
          const item = items.shift();
          if (item !== undefined) {
            return Promise.resolve({ value: item, done: false });
          }
          if (closed) {
            return Promise.resolve({ value: undefined, done: true });
          }
          return new Promise((resolve) => {
            waiters.push(resolve);
          });
        },
      };
    },
  };
}

function readTimeoutMs(value: string | undefined): number {
  if (value === undefined || value.trim().length === 0) {
    return DEFAULT_TIMEOUT_MS;
  }
  const timeoutMs = Number(value);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error("IENGINEER_LLM_TIMEOUT_MS must be a positive integer");
  }
  return timeoutMs;
}

export interface LiveEngineerBridgeOptions {
  output: AudifyAudioOutput;
  outputFormat: AudioOutputFormat;
  beepPreset: RadioBeepPreset;
  intensity: number;
  arbiter: SharedRadioArbiter<SpotterValidationState>;
  getSnapshot: () => LiveRaceSnapshot | undefined;
}

export interface LiveEngineerBridge {
  /** Feed every frame so the engineer can speak up on his own. */
  update(frame: Frame, state: EngineState): void;
  close(): void;
}

export function startLiveEngineerBridge(
  options: LiveEngineerBridgeOptions,
): LiveEngineerBridge | undefined {
  if (existsSync(".env")) {
    process.loadEnvFile(".env");
  }
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    console.error("[engineer] GEMINI_API_KEY is missing; Radio problem. Spotter continues.");
    return undefined;
  }

  let inputAudio: ReturnType<typeof createRtAudioInput>;
  let inputDeviceId: number;
  let inputSampleRateHz: number;
  let inputDeviceName: string;
  try {
    inputAudio = createRtAudioInput();
    const inputDevices = inputAudio.getDevices().filter((device) => device.inputChannels > 0);
    if (inputDevices.length === 0) {
      console.error("[engineer] no microphone available; spotter continues without engineer.");
      return undefined;
    }
    const configuredInputId = resolveAudioInputDeviceId(
      process.env.IENGINEER_AUDIO_INPUT_DEVICE_ID,
      inputDevices,
    );
    inputDeviceId =
      configuredInputId === undefined || configuredInputId === -1
        ? inputAudio.getDefaultInputDevice()
        : configuredInputId;
    const inputDevice = inputDevices.find((device) => device.id === inputDeviceId);
    if (inputDevice === undefined) {
      console.error(`[engineer] microphone ${inputDeviceId} unavailable; spotter continues.`);
      return undefined;
    }
    inputDeviceName = inputDevice.name;
    inputSampleRateHz = getAudioInputSampleRate(inputDevice);
  } catch (error: unknown) {
    console.error(
      `[engineer] mic init failed (${error instanceof Error ? error.message : String(error)}); spotter continues.`,
    );
    return undefined;
  }

  let turnSeq = 0;
  let activeTurnId = "race-ptt-0";
  let activeAbort: AbortController | undefined;
  let activeQueue: PushableQueue<AudioClip> | undefined;
  let activeProcessor: StreamingRadioProcessor | undefined;
  let openedTransmission = false;
  let reportedRadioProblem = false;

  const reportRadioProblemOnce = (reason: string): void => {
    if (reportedRadioProblem) return;
    reportedRadioProblem = true;
    console.log("Radio problem.");
    console.error(`[engineer] ${reason}`);
  };

  const stopActivePlayback = (): void => {
    activeAbort?.abort(new Error("interrupted"));
    activeQueue?.close();
    activeAbort = undefined;
    activeQueue = undefined;
    activeProcessor = undefined;
    openedTransmission = false;
  };

  const onAudioChunk = (chunk: LiveAudioChunk): void => {
    if (activeProcessor === undefined || activeQueue === undefined) return;
    if (!openedTransmission) {
      openedTransmission = true;
      const openClip = activeProcessor.getOpeningClip();
      if (openClip.samples.length > 0) {
        activeQueue.push(openClip);
      }
    }
    activeQueue.push(activeProcessor.processChunk(chunk));
  };

  const liveSession = new LiveEngineerSession({
    connect: createLiveConnect(apiKey),
    model: process.env.IENGINEER_LIVE_MODEL?.trim() || DEFAULT_MODEL,
    voiceName: process.env.IENGINEER_VOICE?.trim() || DEFAULT_VOICE,
    tools: createLiveRaceTools(options.getSnapshot, { includeDriverNames: process.env.IENGINEER_SEND_DRIVER_NAMES === "true" }),
    timeoutMs: readTimeoutMs(process.env.IENGINEER_LLM_TIMEOUT_MS),
    onAudioChunk,
    onInterrupted: stopActivePlayback,
  });

  // Connect off the telemetry hot path so spotter never waits on the network.
  void liveSession.connect().then(
    () => {
      reportedRadioProblem = false;
      console.error("[engineer] Gemini Live connected.");
    },
    (error: unknown) => {
      reportRadioProblemOnce(
        `connect failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  );

  /** Streams one Live turn, asked or announced, through the radio. */
  const playTurn = (start: () => Promise<LiveEngineerTurnResult>): Promise<void> =>
    options.arbiter.runEngineerTurn(
      async () => {
        const controller = new AbortController();
        const queue = createPushableQueue<AudioClip>();
        const processor = createStreamingRadioProcessor({
          inputSampleRateHz: DEFAULT_INPUT_SAMPLE_RATE_HZ,
          outputFormat: options.outputFormat,
          filterPreset: "medium",
          beepPreset: options.beepPreset,
          intensity: options.intensity,
        });
        activeAbort = controller;
        activeQueue = queue;
        activeProcessor = processor;
        openedTransmission = false;
        const playback = options.output
          .playStream(queue, controller.signal)
          .catch((error: unknown) => {
            if (!controller.signal.aborted) {
              console.error(
                `[engineer] playback error: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          });
        try {
          const result = await start();
          if (openedTransmission && !result.interrupted) {
            const closeClip = processor.getClosingClip();
            if (closeClip.samples.length > 0) {
              queue.push(closeClip);
            }
          }
          queue.close();
          await playback;
          if (result.inputTranscript.length > 0) {
            console.log(`You: ${result.inputTranscript}`);
          }
          if (result.transcript.length > 0) {
            console.log(`Engineer: ${result.transcript}`);
          } else if (!result.interrupted && result.inputTranscript.length === 0) {
            console.log("Say again.");
          }
        } catch (error: unknown) {
          stopActivePlayback();
          await playback.catch(() => undefined);
          reportRadioProblemOnce(error instanceof Error ? error.message : String(error));
        } finally {
          stopActivePlayback();
        }
      },
      () => {
        liveSession.interruptActiveTurn();
        stopActivePlayback();
      },
    );

  // --- The engineer speaking on his own ---
  const proactive = process.env.IENGINEER_PROACTIVE !== "false";
  const includeNames = process.env.IENGINEER_SEND_DRIVER_NAMES === "true";
  const detector = new RaceEventDetector();
  const gapSeconds = Number(process.env.IENGINEER_PROACTIVE_GAP_SECONDS || 20);
  const radio = new ProactiveRadio({
    minGapMs: Number.isFinite(gapSeconds) && gapSeconds >= 0 ? gapSeconds * 1000 : 20_000,
  });
  let pttHeld = false;
  let announcing = false;

  const announce = (event: RaceEvent): void => {
    announcing = true;
    turnSeq += 1;
    const turnId = `race-event-${turnSeq}`;
    console.error(`[engineer] event ${event.type}`);
    void playTurn(async () => {
      // The driver may have pressed the button while this waited for the radio.
      if (pttHeld) return { inputTranscript: "", transcript: "", interrupted: true, toolRounds: 0 };
      return liveSession.announce(turnId, eventPrompt(event, includeNames));
    })
      .catch(() => undefined)
      .finally(() => {
        announcing = false;
      });
  };

  const beeps = createPttBeeps(options.outputFormat);
  const playBeep = (clip: AudioClip): void => {
    void options.arbiter
      .runWhenIdle(() => options.output.play(clip, new AbortController().signal))
      .catch((error: unknown) => {
        console.error(`[engineer] beep failed: ${error instanceof Error ? error.message : String(error)}`);
      });
  };

  let startPromise: Promise<void> | undefined;
  let pendingChunks: Buffer[] = [];
  const ptt = new PttController({
    onInterrupt: () => {
      liveSession.interruptActiveTurn();
      stopActivePlayback();
    },
    onActivityStart: () => {
      turnSeq += 1;
      activeTurnId = `race-ptt-${turnSeq}`;
      pendingChunks = [];
      startPromise = liveSession.startActivity(activeTurnId).then(() => {
        reportedRadioProblem = false;
        for (const chunk of pendingChunks) {
          liveSession.sendAudioChunk(chunk);
        }
        pendingChunks = [];
      });
    },
    onAudioChunk: (chunk) => {
      if (pendingChunks.length > 0 || startPromise === undefined) {
        pendingChunks.push(chunk);
        return;
      }
      void startPromise.then(
        () => liveSession.sendAudioChunk(chunk),
        () => undefined,
      );
    },
    onActivityEnd: async () => {
      const turnStart = startPromise;
      startPromise = undefined;
      await playTurn(async () => {
        await turnStart;
        return liveSession.endActivity();
      });
    },
    onShortPress: () => {
      console.error("[engineer] ignored press (< 250 ms)");
    },
    onSilentCapture: () => {
      console.log("Say again.");
    },
  });

  const mic = new AudifyAudioInput(
    {
      sampleRateHz: inputSampleRateHz,
      deviceId: inputDeviceId,
      onPcmChunk: (chunk) => ptt.pushAudio(chunk),
    },
    { audio: inputAudio },
  );
  let pttInput: PttInput | undefined;
  let closed = false;
  void openPreferredPttInput((message) => console.error(message.replace("[ptt]", "[engineer]"))).then(
    ({ input, mode }) => {
      if (closed) {
        input.close();
        return;
      }
      pttInput = input;
      input.onPress(() => {
        if (pttHeld) return;
        console.error(
          mode === "wheel"
            ? "[engineer] recording... (release button to send)"
            : "[engineer] recording... (press Space/Enter again to send)",
        );
        pttHeld = true;
        ptt.press();
        playBeep(beeps.press);
      });
      input.onRelease(() => {
        if (!pttHeld) return;
        pttHeld = false;
        // Queued before the release so it plays ahead of the answer.
        playBeep(beeps.release);
        ptt.release();
      });
      console.error(
        mode === "wheel"
          ? "[engineer] hold bound wheel button to talk, release to send."
          : "[engineer] press Space/Enter to talk, again to send.",
      );
    },
  );

  console.error(`[engineer] mic=${inputDeviceName} (${inputSampleRateHz}Hz -> 16000Hz)`);

  return {
    update(frame: Frame, state: EngineState): void {
      if (!proactive || closed) return;
      const now = performance.now();
      radio.add(detector.update(frame, state), now);
      const event = radio.next(frame, now, pttHeld || announcing || liveSession.isBusy);
      if (event !== undefined) announce(event);
    },
    close(): void {
      closed = true;
      pttInput?.close();
      mic.close();
      stopActivePlayback();
      liveSession.close();
    },
  };
}
