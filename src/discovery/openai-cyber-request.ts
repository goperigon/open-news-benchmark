export type OpenAiReasoningEffort = 'low' | 'medium' | 'high'

/** Default `low` — GPT-5 Responses API otherwise defaults to medium reasoning spend. */
export function openAiCyberReasoningEffort(): OpenAiReasoningEffort | undefined {
  const raw = process.env.OPENAI_CYBER_REASONING_EFFORT?.trim().toLowerCase()
  if (raw === 'none' || raw === 'off' || raw === 'skip') {
    return undefined
  }
  if (raw === 'low' || raw === 'medium' || raw === 'high') {
    return raw
  }
  if (raw === '') {
    return 'low'
  }
  return 'low'
}

function modelSupportsReasoningEffort(model: string): boolean {
  const id = model.trim().toLowerCase()
  return id.startsWith('gpt-5') || id.startsWith('o1') || id.startsWith('o3') || id.startsWith('o4')
}

/** Merge harness cost knobs into an OpenAI Responses API body (mutates `body`). */
export function applyOpenAiCyberCostOptions(body: Record<string, unknown>, model: string): void {
  const effort = openAiCyberReasoningEffort()
  if (!effort || !modelSupportsReasoningEffort(model)) {
    return
  }
  body.reasoning = { effort }
}
