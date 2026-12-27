import { describe, expect, it } from "vitest";
import type { Interactions } from "@google/genai";
import {
  GeminiProvider,
  type GeminiInteractionClient,
  type GeminiInteractionRequest,
} from "../gemini-provider";

describe("GeminiProvider", () => {
  it("streams stateless turns and keeps tool results in client-side history", async () => {
    const requests: GeminiInteractionRequest[] = [];
    const signal = new AbortController().signal;
    const thoughtStep: Interactions.Step = { type: "thought" };
    const firstCall: Interactions.Step = {
      type: "function_call",
      id: "call-gap",
      name: "get_gaps",
      arguments: {},
    };
    const client: GeminiInteractionClient = {
      async create(request, options) {
        requests.push(request);
        expect(options).toEqual({ signal, maxRetries: 0 });
        if (requests.length === 1) {
          return events([
            { event_type: "step.start", index: 0, step: thoughtStep },
            {
              event_type: "step.delta",
              index: 0,
              delta: { type: "thought_signature", signature: "opaque-signature" },
            },
            { event_type: "step.start", index: 1, step: firstCall },
            {
              event_type: "step.delta",
              index: 1,
              delta: { type: "arguments_delta", arguments: "{}" },
            },
            {
              event_type: "interaction.completed",
              interaction: {
                id: "interaction-1",
                status: "requires_action",
              },
            },
          ]);
        }
        return events([
          {
            event_type: "step.delta",
            index: 0,
            delta: { type: "text", text: "Gap is 1.2 seconds." },
          },
          {
            event_type: "interaction.completed",
            interaction: {
              id: "interaction-2",
              status: "completed",
              steps: [
                {
                  type: "model_output",
                  content: [{ type: "text", text: "Gap is 1.2 seconds." }],
                },
              ],
            },
          },
        ]);
      },
    };
    const provider = new GeminiProvider(
      { apiKey: "test-key", model: "test-model" },
      client,
    );
    const conversation = provider.createConversation(
      "Use only tools.",
      "What's the gap?",
      [
        {
          name: "get_gaps",
          description: "Get adjacent gaps.",
          parametersJsonSchema: {
            type: "object",
            additionalProperties: false,
          },
        },
      ],
    );

    const toolTurn = await conversation.next([], signal);
    expect(toolTurn).toEqual({
      text: "",
      toolCalls: [{ id: "call-gap", name: "get_gaps", arguments: {} }],
    });
    const answerTurn = await conversation.next(
      [
        {
          callId: "call-gap",
          name: "get_gaps",
          result: { ahead: { value: { gapSeconds: 1.2 } } },
        },
      ],
      signal,
    );

    expect(answerTurn).toEqual({
      text: "Gap is 1.2 seconds.",
      toolCalls: [],
    });
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request).toMatchObject({
        model: "test-model",
        system_instruction: "Use only tools.",
        store: false,
        stream: true,
        tools: [
          {
            name: "get_gaps",
            parameters: {
              type: "object",
              additionalProperties: false,
            },
          },
        ],
      });
      expect(request.tools[0]).not.toHaveProperty("parametersJsonSchema");
    }
    expect(requests[1]?.input).toContainEqual({
      type: "function_result",
      call_id: "call-gap",
      name: "get_gaps",
      result: JSON.stringify({ ahead: { value: { gapSeconds: 1.2 } } }),
    });
    expect(requests[1]?.input).toContainEqual({
      type: "thought",
      signature: "opaque-signature",
    });
  });
});

async function* events(
  input: readonly Interactions.InteractionSSEEvent[],
): AsyncIterable<Interactions.InteractionSSEEvent> {
  yield* input;
}
