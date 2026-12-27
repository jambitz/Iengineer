import { describe, expect, it } from "vitest";
import type { LlmConversation, LlmProvider, ProviderTurn } from "../provider";
import { createRaceTools } from "../tools";
import { createEngine } from "../../engine";
import type { Frame } from "../../contracts";
import { runQuestion, AgentTimeoutError, AgentToolLimitError } from "../agent";

function frame(): Frame {
  return {
    sessionTimeSeconds: 12,
    sessionNum: 1,
    playerCarIdx: 0,
    sessionFlags: 0,
    sessionLapsRemainEx: null,
    sessionTimeRemainSeconds: null,
    player: {
      speedMps: 0,
      lap: 1,
      lapDistPct: 0.1,
      throttle: 0,
      brake: 0,
      steeringAngleRad: 0,
      fuelLiters: 40,
      incidents: 0,
    },
    cars: [],
    carLeftRight: 0,
  };
}

function providerWithTurns(turns: ProviderTurn[]): LlmProvider {
  return {
    createConversation() {
      return {
        async next() {
          const turn = turns.shift();
          if (turn === undefined) {
            throw new Error("fake provider ran out of responses");
          }
          return turn;
        },
      };
    },
  };
}

describe("runQuestion", () => {
  it("executes a validated read-only tool and feeds its result to the next model turn", async () => {
    const state = {
      ...createEngine().update(frame()),
      gapAhead: {
        status: "ok" as const,
        value: { gapSeconds: 1.2, lapsApart: 0 },
        sampleCount: 2,
      },
    };
    let followupResults: unknown;
    const provider: LlmProvider = {
      createConversation(systemInstruction, question, definitions) {
        expect(systemInstruction).toContain("Never calculate");
        expect(question).toBe("What's the gap ahead?");
        expect(definitions.map((tool) => tool.name)).toContain("get_gaps");
        let responseIndex = 0;
        return {
          async next(toolResults) {
            responseIndex += 1;
            if (responseIndex === 1) {
              return {
                text: "",
                toolCalls: [
                  { id: "call-1", name: "get_gaps", arguments: {} },
                ],
              };
            }
            followupResults = toolResults;
            return { text: "The gap ahead is 1.2 seconds.", toolCalls: [] };
          },
        };
      },
    };

    const answer = await runQuestion({
      question: "What's the gap ahead?",
      provider,
      tools: createRaceTools(state, 0),
      timeoutMs: 1000,
    });

    expect(answer).toBe("The gap ahead is 1.2 seconds.");
    expect(followupResults).toMatchObject([
      {
        name: "get_gaps",
        result: {
          ahead: { status: "ok", value: { gapSeconds: 1.2 } },
        },
      },
    ]);
  });

  it("stops after the configured tool-call limit", async () => {
    const state = createEngine().update(frame());
    const tools = createRaceTools(state, 0);
    const turns: ProviderTurn[] = Array.from({ length: 4 }, (_, index) => ({
      text: "",
      toolCalls: [
        {
          id: `call-${index}`,
          name: "get_gaps",
          arguments: {},
        },
      ],
    }));

    await expect(
      runQuestion({
        question: "Gap?",
        provider: providerWithTurns(turns),
        tools,
        timeoutMs: 1000,
        maxToolCalls: 3,
      }),
    ).rejects.toBeInstanceOf(AgentToolLimitError);
  });

  it("aborts a provider that exceeds the turn timeout", async () => {
    let sawAbort = false;
    const provider: LlmProvider = {
      createConversation(): LlmConversation {
        return {
          next(_toolResults, signal) {
            return new Promise<ProviderTurn>((_resolve, reject) => {
              signal.addEventListener(
                "abort",
                () => {
                  sawAbort = true;
                  reject(new Error("aborted"));
                },
                { once: true },
              );
            });
          },
        };
      },
    };

    await expect(
      runQuestion({
        question: "Gap?",
        provider,
        tools: createRaceTools(createEngine().update(frame()), 0),
        timeoutMs: 5,
      }),
    ).rejects.toBeInstanceOf(AgentTimeoutError);
    expect(sawAbort).toBe(true);
  });
});
