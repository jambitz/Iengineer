import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createEngine, type EngineState } from "../../engine";
import { ReplaySource } from "../../telemetry";
import { createRaceTools } from "../tools";

const evalCaseSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["standard", "unknown", "misheard", "out_of_scope"]),
  fixture: z.string(),
  sessionNum: z.number().int().nonnegative(),
  atSeconds: z.number().nonnegative(),
  question: z.string().min(1),
  expectedTool: z.string().nullable(),
  expectedNumbers: z.array(
    z.object({
      path: z.string(),
      value: z.number(),
      tolerance: z.number().nonnegative(),
    }),
  ),
  expectedUnknown: z.array(z.string()),
});

const evalCases = z
  .array(evalCaseSchema)
  .parse(
    JSON.parse(
      readFileSync(
        new URL("../../../evals/phase-1.json", import.meta.url),
        "utf8",
      ),
    ),
  );

type EvalCase = z.infer<typeof evalCaseSchema>;

describe("phase-one replay evals", () => {
  it("covers the required question types and at least twenty cases", () => {
    expect(evalCases.length).toBeGreaterThanOrEqual(20);
    expect(evalCases.some((testCase) => testCase.kind === "unknown")).toBe(true);
    expect(evalCases.some((testCase) => testCase.kind === "misheard")).toBe(true);
    expect(evalCases.some((testCase) => testCase.kind === "out_of_scope")).toBe(
      true,
    );
    expect(new Set(evalCases.map((testCase) => testCase.fixture)).size).toBe(2);
  });

  it(
    "matches expected tool numbers and unknowns from both replay fixtures",
    async () => {
      const casesByFixture = new Map<string, EvalCase[]>();
      for (const testCase of evalCases) {
        if (testCase.expectedTool === null) {
          continue;
        }
        const fixtureCases = casesByFixture.get(testCase.fixture) ?? [];
        fixtureCases.push(testCase);
        casesByFixture.set(testCase.fixture, fixtureCases);
      }
      const snapshots = new Map<
        string,
        { frameTime: number; state: EngineState }
      >();

      for (const [fixture, cases] of casesByFixture) {
        const evaluated = await replayThroughTargets(fixture, cases);
        for (const [caseId, snapshot] of evaluated) {
          snapshots.set(caseId, snapshot);
        }
      }

      for (const testCase of evalCases) {
        if (testCase.expectedTool === null) {
          continue;
        }
        const snapshot = snapshots.get(testCase.id);
        if (snapshot === undefined) {
          throw new Error(`eval ${testCase.id} did not get a replay snapshot`);
        }
        const ageMs = Math.round(
          (testCase.atSeconds - snapshot.frameTime) * 1000,
        );
        const tool = createRaceTools(snapshot.state, ageMs).find(
          (candidate) => candidate.name === testCase.expectedTool,
        );
        if (tool === undefined) {
          throw new Error(`eval ${testCase.id} expects an unavailable tool`);
        }
        const result = tool.execute({});
        for (const expected of testCase.expectedNumbers) {
          const actual = getPath(result, expected.path);
          expect(
            typeof actual === "number" &&
              Math.abs(actual - expected.value) <= expected.tolerance,
            `${testCase.id}: ${expected.path} should be ${expected.value}, got ${String(actual)}`,
          ).toBe(true);
        }
        for (const path of testCase.expectedUnknown) {
          expect(getPath(result, path), `${testCase.id}: ${path}`).toBe(
            "unknown",
          );
        }
      }
    },
    30_000,
  );
});

async function replayThroughTargets(
  fixture: string,
  cases: readonly EvalCase[],
): Promise<Map<string, { frameTime: number; state: EngineState }>> {
  const targets = [...cases].sort((left, right) => left.atSeconds - right.atSeconds);
  const source = new ReplaySource({
    path: resolve(process.cwd(), fixture),
    speed: "max",
  });
  const engine = createEngine();
  const evaluated = new Map<string, { frameTime: number; state: EngineState }>();
  let sessionInfo:
    | Parameters<typeof engine.update>[1]
    | undefined;
  let previous:
    | { frameTime: number; sessionNum: number | null; state: EngineState }
    | undefined;
  let targetIndex = 0;

  source.onSession((session) => {
    sessionInfo = session;
  });
  source.onFrame((frame) => {
    const current = {
      frameTime: frame.sessionTimeSeconds,
      sessionNum: frame.sessionNum ?? null,
      state:
        sessionInfo === undefined
          ? engine.update(frame)
          : engine.update(frame, sessionInfo),
    };
    while (targetIndex < targets.length) {
      const target = targets[targetIndex];
      if (target === undefined || target.atSeconds >= current.frameTime) {
        break;
      }
      if (previous?.sessionNum !== target.sessionNum) {
        throw new Error(`eval ${target.id} has no frame in its requested session`);
      }
      evaluated.set(target.id, {
        frameTime: previous.frameTime,
        state: previous.state,
      });
      targetIndex += 1;
    }
    previous = current;
  });
  await source.start();

  if (targetIndex !== targets.length) {
    throw new Error(`fixture ${fixture} ended before all eval timestamps`);
  }
  return evaluated;
}

function getPath(value: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((current, key) => {
    if (current === null || typeof current !== "object") {
      return undefined;
    }
    return (current as Record<string, unknown>)[key];
  }, value);
}
