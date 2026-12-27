export interface ProviderToolDefinition {
  name: string;
  description: string;
  parametersJsonSchema: unknown;
}

export interface ProviderToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export interface ProviderToolResult {
  callId: string;
  name: string;
  result: unknown;
}

export interface ProviderTurn {
  text: string;
  toolCalls: readonly ProviderToolCall[];
}

export interface LlmConversation {
  next(
    toolResults: readonly ProviderToolResult[],
    signal: AbortSignal,
  ): Promise<ProviderTurn>;
}

export interface LlmProvider {
  createConversation(
    systemInstruction: string,
    question: string,
    tools: readonly ProviderToolDefinition[],
  ): LlmConversation;
}
