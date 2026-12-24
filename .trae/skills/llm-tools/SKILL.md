---
name: llm-tools
description: Use when designing or changing LLM tools, prompts, the agent loop, conversation context, the engineer persona or evals.
---
# LLM loop and context

## Tools
- One tool per driver question, not one per telemetry variable.
- Define inputs and outputs with Zod in `contracts`.
- Return interpreted data with units, sample size and `dataAgeMs`.
- Return `{ status: "unknown", reason }` instead of a guess or a thrown error.

## Loop
- Write the loop directly; no agent framework.
- Cap tool rounds per turn (start with 3) and set a timeout.
- A new push-to-talk press cancels the current response.
- Keep the provider behind an interface.

## Context
- Stable content first (persona, rules, tool definitions) so prompt caching can apply.
- Send a compact state summary plus the last few exchanges, never raw telemetry.

## Radio style
Short sentences, most important fact first. Answer in the driver's language.

## Evals
Every new tool or prompt change needs cases in `evals/`: question, fixture, expected tool, expected numbers. Include cases where the right answer is "I don't know".
