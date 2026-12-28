import { existsSync } from "node:fs";
import {
  LiveEngineerError,
  LiveEngineerSession,
  LiveEngineerTimeoutError,
  type LiveAudioChunk,
  type LiveEngineerTimingEvent,
} from "../agent/live-engineer";
import { readReplaySnapshot } from "../agent/replay-snapshot";
import { createSnapshotTools } from "../agent/tools";
import type { AudioClip } from "../voice/audio-assets";
import {
  getAudioOutputFormat,
  resolveAudioOutputDeviceId,
} from "../voice/audio-device-config";
import {
  AudifyAudioInput,
  createRtAudioInput,
  getAudioInputSampleRate,
  resolveAudioInputDeviceId,
} from "../voice/audify-input";
import { AudifyAudioOutput, createRtAudio, type RtAudioPort } from "../voice/audify-output";
import { createLiveConnect } from "../voice/live-voice-generator";
import { openPreferredPttInput } from "../voice/ptt-binding";
import { PttController } from "../voice/ptt-input";
import {
  createStreamingRadioProcessor,
  type StreamingRadioProcessor,
} from "../voice/streaming-radio";
import { parsePttLiveOptions } from "./ptt-live-options";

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

function selectOutputDevice(audio: RtAudioPort): { deviceId: number; name: string } {
  const outputDevices = audio.getDevices().filter((device) => device.outputChannels > 0);
  if (outputDevices.length === 0) {
    throw new Error("No audio output devices are available");
  }
  const configuredId = resolveAudioOutputDeviceId(
    process.env.IENGINEER_AUDIO_DEVICE_ID,
    outputDevices,
  );
  const deviceId =
    configuredId === undefined || configuredId === -1
      ? audio.getDefaultOutputDevice()
      : configuredId;
  const device = outputDevices.find((candidate) => candidate.id === deviceId);
  if (device === undefined) {
    throw new Error(`Audio output device ${deviceId} is not available`);
  }
  return { deviceId: device.id, name: device.name };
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

async function main(): Promise<void> {
  if (existsSync(".env")) {
    process.loadEnvFile(".env");
  }
  const options = parsePttLiveOptions(process.argv.slice(2));
  const audio = createRtAudio();
  const inputAudio = createRtAudioInput();
  const inputDevices = inputAudio.getDevices().filter((device) => device.inputChannels > 0);

  if (options.listInputDevices) {
    if (inputDevices.length === 0) {
      console.log("No audio input devices available.");
      return;
    }
    const defaultId = inputAudio.getDefaultInputDevice();
    for (const device of inputDevices) {
      const marker = device.id === defaultId ? " (default)" : "";
      console.log(
        `${device.id}: ${device.name}${marker} [channels=${device.inputChannels}, preferred=${device.preferredSampleRate}Hz]`,
      );
    }
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is required; set it in .env or the environment");
  }
  const configuredIntensity = process.env.IENGINEER_RADIO_INTENSITY;
  const intensity = configuredIntensity === undefined ? 1 : Number(configuredIntensity);
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1) {
    throw new RangeError("IENGINEER_RADIO_INTENSITY must be between 0 and 1");
  }

  const configuredInputId = resolveAudioInputDeviceId(
    process.env.IENGINEER_AUDIO_INPUT_DEVICE_ID,
    inputDevices,
  );
  const inputDeviceId =
    configuredInputId === undefined || configuredInputId === -1
      ? inputAudio.getDefaultInputDevice()
      : configuredInputId;
  const inputDevice = inputDevices.find((device) => device.id === inputDeviceId);
  if (inputDevice === undefined) {
    throw new Error(`Audio input device ${inputDeviceId} is not available`);
  }
  const inputSampleRateHz = getAudioInputSampleRate(inputDevice);

  const selectedOutput = selectOutputDevice(audio);
  const outputDevice = audio
    .getDevices()
    .find((device) => device.id === selectedOutput.deviceId);
  if (outputDevice === undefined) {
    throw new Error(`Audio output device ${selectedOutput.deviceId} is not available`);
  }
  const outputFormat = getAudioOutputFormat(outputDevice);

  const snapshot = await readReplaySnapshot({
    path: options.replayPath!,
    atSeconds: options.atSeconds!,
    ...(options.sessionNum === undefined ? {} : { sessionNum: options.sessionNum }),
  });
  const tools = createSnapshotTools(snapshot.engineState, snapshot.snapshotAgeMs, {
    includeDriverNames: process.env.IENGINEER_SEND_DRIVER_NAMES === "true",
  });
  const output = new AudifyAudioOutput(
    { ...outputFormat, deviceId: selectedOutput.deviceId },
    { audio },
  );

  let turnSeq = 0;
  let activeTurnId = "ptt-0";
  let releaseAtMs: number | undefined;
  let activeAbort: AbortController | undefined;
  let activeQueue: PushableQueue<AudioClip> | undefined;
  let activeProcessor: StreamingRadioProcessor | undefined;
  let activePlayback: Promise<void> | undefined;
  let openedTransmission = false;

  const logTiming = (event: LiveEngineerTimingEvent): void => {
    const delta =
      releaseAtMs === undefined ? "" : ` +${(event.timestampMs - releaseAtMs).toFixed(1)}ms`;
    const tool = event.toolName === undefined ? "" : ` tool=${event.toolName}`;
    console.error(`[timing] turn=${event.turnId} stage=${event.stage}${tool}${delta}`);
  };

  const stopActivePlayback = (): void => {
    activeAbort?.abort(new Error("interrupted"));
    activeQueue?.close();
    activeAbort = undefined;
    activeQueue = undefined;
    activeProcessor = undefined;
    openedTransmission = false;
  };

  const beginTurnPlayback = (turnId: string): void => {
    stopActivePlayback();
    const controller = new AbortController();
    const queue = createPushableQueue<AudioClip>();
    const processor = createStreamingRadioProcessor({
      inputSampleRateHz: DEFAULT_INPUT_SAMPLE_RATE_HZ,
      outputFormat,
      filterPreset: options.filterPreset,
      beepPreset: options.beepPreset,
      intensity,
    });
    activeAbort = controller;
    activeQueue = queue;
    activeProcessor = processor;
    openedTransmission = false;
    activePlayback = output
      .playStream(queue, controller.signal, () => {
        logTiming({ turnId, stage: "output-write-start", timestampMs: performance.now() });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          console.error(`[ptt] playback error: ${error instanceof Error ? error.message : String(error)}`);
        }
      });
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
    tools,
    timeoutMs: readTimeoutMs(process.env.IENGINEER_LLM_TIMEOUT_MS),
    onAudioChunk,
    onInterrupted: stopActivePlayback,
    onTiming: logTiming,
  });

  await liveSession.connect();

  let startPromise: Promise<void> | undefined;
  let pendingChunks: Buffer[] = [];
  const ptt = new PttController({
    onInterrupt: () => {
      liveSession.interruptActiveTurn();
      stopActivePlayback();
    },
    onActivityStart: () => {
      turnSeq += 1;
      activeTurnId = `ptt-${turnSeq}`;
      releaseAtMs = undefined;
      pendingChunks = [];
      console.error(`[timing] turn=${activeTurnId} stage=ptt-press`);
      beginTurnPlayback(activeTurnId);
      startPromise = liveSession.startActivity(activeTurnId).then(() => {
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
      void startPromise.then(() => {
        liveSession.sendAudioChunk(chunk);
      });
    },
    onActivityEnd: async () => {
      releaseAtMs = performance.now();
      console.error(`[timing] turn=${activeTurnId} stage=ptt-release +0.0ms`);
      try {
        await startPromise;
        startPromise = undefined;
        const result = await liveSession.endActivity();
        if (openedTransmission && !result.interrupted && activeProcessor !== undefined && activeQueue !== undefined) {
          const closeClip = activeProcessor.getClosingClip();
          if (closeClip.samples.length > 0) {
            activeQueue.push(closeClip);
          }
        }
        activeQueue?.close();
        await activePlayback;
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
        if (error instanceof LiveEngineerTimeoutError || error instanceof LiveEngineerError) {
          console.log("Radio problem.");
          return;
        }
        console.error(`[ptt] error: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    onShortPress: () => {
      console.error("[ptt] ignored press (< 250 ms)");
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
  const { input: pttInput, mode: pttMode } = await openPreferredPttInput();
  pttInput.onPress(() => {
    console.error(
      pttMode === "wheel"
        ? "[ptt] recording... (release button to send)"
        : "[ptt] recording... (press Space/Enter again to send)",
    );
    ptt.press();
  });
  pttInput.onRelease(() => {
    ptt.release();
  });

  console.error(`[ptt] mic=${inputDevice.name} (${inputSampleRateHz}Hz -> 16000Hz)`);
  console.error(`[ptt] speaker=${selectedOutput.name}`);
  console.error(
    pttMode === "wheel"
      ? "[ptt] ready. Hold bound wheel button to talk, release to send. Ctrl+C to quit."
      : "[ptt] ready. Press Space/Enter to talk, again to send. Ctrl+C to quit.",
  );

  await new Promise<void>((resolve) => {
    const shutdown = (): void => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      resolve();
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  });

  pttInput.close();
  mic.close();
  stopActivePlayback();
  liveSession.close();
  await output.close();
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
