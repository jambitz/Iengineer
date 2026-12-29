import type { RaceTool } from "./tools";
import type {
  LlmProvider,
  ProviderToolResult,
} from "./provider";
import { getEngineerSystemInstruction } from "./prompt";

export class AgentTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`LLM request exceeded ${timeoutMs} ms`);
    this.name = "AgentTimeoutError";
  }
}

export class AgentToolLimitError extends Error {
  constructor(maxToolCalls: number) {
    super(`LLM exceeded the ${maxToolCalls}-tool-call limit`);
    this.name = "AgentToolLimitError";
  }
}

export interface RunQuestionOptions {
  question: string;
  provider: LlmProvider;
  tools: readonly RaceTool[];
  timeoutMs: number;
  maxToolCalls?: number;
}

export async function runQuestion(options: RunQuestionOptions): Promise<string> {
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0) {
    throw new RangeError("LLM timeout must be a positive integer");
  }
  const maxToolCalls = options.maxToolCalls ?? 3;
  if (!Number.isSafeInteger(maxToolCalls) || maxToolCalls < 0) {
    throw new RangeError("maximum tool calls must be a nonnegative integer");
  }

  const toolMap = new Map(options.tools.map((tool) => [tool.name, tool]));
  const conversation = options.provider.createConversation(
    getEngineerSystemInstruction(),
    options.question,
    options.tools,
  );
  const controller = new AbortController();
  let timedOut = false;
  let timeoutHandle: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new AgentTimeoutError(options.timeoutMs));
    }, options.timeoutMs);
  });

  let toolCallCount = 0;
  let toolResults: ProviderToolResult[] = [];
  try {
    while (true) {
      let response;
      try {
        response = await Promise.race([
          conversation.next(toolResults, controller.signal),
          timeout,
        ]);
      } catch (error: unknown) {
        if (timedOut) {
          throw new AgentTimeoutError(options.timeoutMs);
        }
        throw error;
      }

      if (response.toolCalls.length === 0) {
        const answer = response.text.trim();
        if (answer.length === 0) {
          throw new Error("LLM returned neither an answer nor a tool call");
        }
        return answer;
      }

      if (toolCallCount + response.toolCalls.length > maxToolCalls) {
        throw new AgentToolLimitError(maxToolCalls);
      }
      toolResults = response.toolCalls.map((call) => {
        const tool = toolMap.get(call.name);
        if (tool === undefined) {
          throw new Error(`LLM requested undeclared tool "${call.name}"`);
        }
        return {
          callId: call.id,
          name: tool.name,
          result: tool.execute(call.arguments),
        };
      });
      toolCallCount += response.toolCalls.length;
    }
  } finally {
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
    }
  }
}
