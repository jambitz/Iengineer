import { existsSync } from "node:fs";
import {
  LiveEngineerError,
  LiveEngineerTimeoutError,
  runLiveQuestion,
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
import { AudifyAudioOutput, createRtAudio, type RtAudioPort } from "../voice/audify-output";
import { createLiveConnect } from "../voice/live-voice-generator";
import { createStreamingRadioProcessor } from "../voice/streaming-radio";
import { parseAskLiveOptions } from "./ask-live-options";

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

function selectAudioDevice(audio: RtAudioPort): {
  deviceId: number;
  name: string;
} {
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

function logTiming(event: LiveEngineerTimingEvent, questionSentAtMs: number | undefined): void {
  const delta =
    questionSentAtMs === undefined
      ? ""
      : ` +${(event.timestampMs - questionSentAtMs).toFixed(1)}ms`;
  const tool = event.toolName === undefined ? "" : ` tool=${event.toolName}`;
  console.error(
    `[timing] turn=${event.turnId} stage=${event.stage}${tool}${delta}`,
  );
}

async function main(): Promise<void> {
  if (existsSync(".env")) {
    process.loadEnvFile(".env");
  }
  const options = parseAskLiveOptions(process.argv.slice(2));
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is required; set it in .env or the environment");
  }
  const configuredIntensity = process.env.IENGINEER_RADIO_INTENSITY;
  const intensity = configuredIntensity === undefined ? 1 : Number(configuredIntensity);
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1) {
    throw new RangeError("IENGINEER_RADIO_INTENSITY must be between 0 and 1");
  }

  const snapshot = await readReplaySnapshot({
    path: options.replayPath,
    atSeconds: options.atSeconds,
    ...(options.sessionNum === undefined ? {} : { sessionNum: options.sessionNum }),
  });
  const model = process.env.IENGINEER_LIVE_MODEL?.trim() || DEFAULT_MODEL;
  const voiceName = process.env.IENGINEER_VOICE?.trim() || DEFAULT_VOICE;
  const timeoutMs = readTimeoutMs(process.env.IENGINEER_LLM_TIMEOUT_MS);
  const tools = createSnapshotTools(snapshot.engineState, snapshot.snapshotAgeMs, {
    includeDriverNames: process.env.IENGINEER_SEND_DRIVER_NAMES === "true",
  });
  const connect = createLiveConnect(apiKey);
  const turnId = `ask-live-${Date.now()}`;
  const abortController = new AbortController();

  let output: AudifyAudioOutput | undefined;
  let playbackPromise: Promise<void> | undefined;
  let audioQueue: PushableQueue<AudioClip> | undefined;
  let processor: ReturnType<typeof createStreamingRadioProcessor> | undefined;
  let openedTransmission = false;
  let questionSentAtMs: number | undefined;

  const onTiming = (event: LiveEngineerTimingEvent): void => {
    if (event.stage === "question-sent") {
      questionSentAtMs = event.timestampMs;
    }
    logTiming(event, questionSentAtMs);
  };

  const onSigint = (): void => {
    abortController.abort(new Error("interrupted"));
  };
  process.on("SIGINT", onSigint);
  process.on("SIGTERM", onSigint);

  if (!options.noAudio) {
    const audio = createRtAudio();
    const selectedDevice = selectAudioDevice(audio);
    const device = audio
      .getDevices()
      .find((candidate) => candidate.id === selectedDevice.deviceId);
    if (device === undefined) {
      throw new Error(`Audio output device ${selectedDevice.deviceId} is not available`);
    }
    const outputFormat = getAudioOutputFormat(device);
    processor = createStreamingRadioProcessor({
      inputSampleRateHz: DEFAULT_INPUT_SAMPLE_RATE_HZ,
      outputFormat,
      filterPreset: options.filterPreset,
      beepPreset: options.beepPreset,
      intensity,
    });
    output = new AudifyAudioOutput(
      { ...outputFormat, deviceId: selectedDevice.deviceId },
      { audio },
    );
    audioQueue = createPushableQueue<AudioClip>();
    playbackPromise = output
      .playStream(audioQueue, abortController.signal, () => {
        onTiming({
          turnId,
          stage: "output-write-start",
          timestampMs: performance.now(),
        });
      })
      .catch((error: unknown) => {
        if (!abortController.signal.aborted) {
          throw error;
        }
      });
  }

  const onAudioChunk = (chunk: LiveAudioChunk): void => {
    if (processor === undefined || audioQueue === undefined) return;
    if (!openedTransmission) {
      openedTransmission = true;
      const openClip = processor.getOpeningClip();
      if (openClip.samples.length > 0) {
        audioQueue.push(openClip);
      }
    }
    audioQueue.push(processor.processChunk(chunk));
  };

  try {
    const result = await runLiveQuestion({
      question: options.question,
      connect,
      model,
      voiceName,
      tools,
      timeoutMs,
      turnId,
      signal: abortController.signal,
      onTiming,
      onAudioChunk,
      onInterrupted: () => {
        abortController.abort(new Error("interrupted"));
        audioQueue?.close();
      },
    });
    if (openedTransmission && !result.interrupted && processor !== undefined && audioQueue !== undefined) {
      const closeClip = processor.getClosingClip();
      if (closeClip.samples.length > 0) {
        audioQueue.push(closeClip);
      }
    }
    audioQueue?.close();
    await playbackPromise;
    if (result.transcript.length > 0) {
      console.log(result.transcript);
    }
  } catch (error: unknown) {
    abortController.abort(new Error("radio-problem"));
    audioQueue?.close();
    await playbackPromise?.catch(() => undefined);
    if (error instanceof LiveEngineerTimeoutError || error instanceof LiveEngineerError) {
      console.log("Radio problem.");
      return;
    }
    throw error;
  } finally {
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigint);
    audioQueue?.close();
    await output?.close();
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
