import { GoogleGenAI, type Interactions } from "@google/genai";
import { z } from "zod";
import type {
  LlmConversation,
  LlmProvider,
  ProviderToolCall,
  ProviderToolDefinition,
  ProviderToolResult,
  ProviderTurn,
} from "./provider";

export class LlmProviderError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "LlmProviderError";
  }
}

export interface GeminiProviderOptions {
  apiKey: string;
  model: string;
}

export interface GeminiInteractionRequest {
  model: string;
  input: Interactions.Step[];
  system_instruction: string;
  tools: Interactions.Tool[];
  store: false;
  stream: true;
  generation_config: { max_output_tokens: number };
}

export interface GeminiInteractionClient {
  create(
    request: GeminiInteractionRequest,
    options: { signal: AbortSignal; maxRetries: 0 },
  ): Promise<AsyncIterable<Interactions.InteractionSSEEvent>>;
}

export class GeminiProvider implements LlmProvider {
  private readonly client: GeminiInteractionClient;

  constructor(
    private readonly options: GeminiProviderOptions,
    client?: GeminiInteractionClient,
  ) {
    if (options.apiKey.trim().length === 0) {
      throw new Error("GEMINI_API_KEY is required");
    }
    if (options.model.trim().length === 0) {
      throw new Error("Gemini model id must not be empty");
    }
    if (client !== undefined) {
      this.client = client;
    } else {
      const sdk = new GoogleGenAI({ apiKey: options.apiKey });
      this.client = {
        create: (request, requestOptions) =>
          sdk.interactions.create(request, requestOptions),
      };
    }
  }

  createConversation(
    systemInstruction: string,
    question: string,
    tools: readonly ProviderToolDefinition[],
  ): LlmConversation {
    return new GeminiConversation(
      this.client,
      this.options.model,
      systemInstruction,
      question,
      tools,
    );
  }
}

class GeminiConversation implements LlmConversation {
  private readonly history: Interactions.Step[];
  private readonly providerTools: Interactions.Tool[];

  constructor(
    private readonly client: GeminiInteractionClient,
    private readonly model: string,
    private readonly systemInstruction: string,
    question: string,
    tools: readonly ProviderToolDefinition[],
  ) {
    this.history = [
      {
        type: "user_input",
        content: [{ type: "text", text: question }],
      },
    ];
    this.providerTools = tools.map((tool) => ({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.parametersJsonSchema,
    }));
  }

  async next(
    toolResults: readonly ProviderToolResult[],
    signal: AbortSignal,
  ): Promise<ProviderTurn> {
    this.history.push(
      ...toolResults.map((toolResult) => {
        const result = JSON.stringify(toolResult.result);
        if (result === undefined) {
          throw new LlmProviderError(
            `Tool "${toolResult.name}" returned a non-serializable result`,
          );
        }
        return {
          type: "function_result" as const,
          call_id: toolResult.callId,
          name: toolResult.name,
          result,
        };
      }),
    );

    let stream;
    try {
      stream = await this.client.create(
        {
          model: this.model,
          input: this.history,
          system_instruction: this.systemInstruction,
          tools: this.providerTools,
          store: false,
          stream: true,
          generation_config: { max_output_tokens: 256 },
        },
        { signal, maxRetries: 0 },
      );
    } catch (error: unknown) {
      throw new LlmProviderError(errorMessage(error), { cause: error });
    }

    const text: string[] = [];
    const stepsByIndex = new Map<number, Interactions.Step>();
    const argumentDeltas = new Map<number, string>();
    const thoughtSignatures = new Map<number, string>();
    let completedInteraction:
      | Extract<
          Interactions.InteractionSSEEvent,
          { event_type: "interaction.completed" }
        >["interaction"]
      | undefined;

    try {
      for await (const event of stream) {
        if (event.event_type === "error") {
          throw new LlmProviderError(
            event.error?.message ?? "Gemini interaction failed",
          );
        }
        if (event.event_type === "step.start") {
          stepsByIndex.set(event.index, event.step);
        } else if (event.event_type === "step.delta") {
          if (event.delta.type === "text") {
            text.push(event.delta.text);
          } else if (
            event.delta.type === "arguments_delta" &&
            event.delta.arguments !== undefined
          ) {
            const previous = argumentDeltas.get(event.index) ?? "";
            argumentDeltas.set(
              event.index,
              previous + event.delta.arguments,
            );
          } else if (
            event.delta.type === "thought_signature" &&
            event.delta.signature !== undefined
          ) {
            thoughtSignatures.set(event.index, event.delta.signature);
          }
        } else if (event.event_type === "interaction.completed") {
          completedInteraction = event.interaction;
        }
      }
    } catch (error: unknown) {
      if (error instanceof LlmProviderError) {
        throw error;
      }
      throw new LlmProviderError(errorMessage(error), { cause: error });
    }

    if (completedInteraction === undefined) {
      throw new LlmProviderError("Gemini interaction ended without a completion event");
    }

    const responseSteps =
      completedInteraction.steps ??
      [...stepsByIndex.entries()]
        .sort(([left], [right]) => left - right)
        .map(([, step]) => step);
    const stepsWithArguments = responseSteps.map((step, index) => {
      if (step.type === "thought") {
        const signature = thoughtSignatures.get(index);
        return signature === undefined ? step : { ...step, signature };
      }
      if (step.type !== "function_call") {
        return step;
      }
      const argumentsDelta = argumentDeltas.get(index);
      if (argumentsDelta === undefined) {
        return step;
      }
      let parsedArguments: unknown;
      try {
        parsedArguments = JSON.parse(argumentsDelta);
      } catch (error: unknown) {
        throw new LlmProviderError(
          "Gemini returned malformed function-call arguments",
          { cause: error },
        );
      }
      let argumentsObject: Record<string, unknown>;
      try {
        argumentsObject = z.record(z.unknown()).parse(parsedArguments);
      } catch (error: unknown) {
        throw new LlmProviderError(
          "Gemini returned invalid function-call arguments",
          { cause: error },
        );
      }
      return {
        ...step,
        arguments: argumentsObject,
      };
    });
    const toolCalls: ProviderToolCall[] = stepsWithArguments.flatMap((step) =>
      step.type === "function_call"
        ? [
            {
              id: step.id,
              name: step.name,
              arguments: step.arguments,
            },
          ]
        : [],
    );
    if (
      completedInteraction.status !== "completed" &&
      !(completedInteraction.status === "requires_action" && toolCalls.length > 0)
    ) {
      throw new LlmProviderError(
        `Gemini interaction ended with status ${completedInteraction.status}`,
      );
    }
    this.history.push(...stepsWithArguments);
    return { text: text.join(""), toolCalls };
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
