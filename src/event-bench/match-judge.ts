import type { EventDefinition } from '../schema/event-definition.ts'
import type { NormalizedEvent } from '../schema/event-bench.ts'
import { displayNamesFromIncidentRow } from './parse-claim.ts'
import type { CyberIncidentRow } from '../store/cyber-db.ts'

export interface MatchJudgeVerdict {
  sameEvent: boolean
  confidence: string
  note: string
}

function parseMatchJudgeJson(text: string): MatchJudgeVerdict {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) {
    throw new Error(`match judge returned no JSON: ${text.slice(0, 120)}`)
  }
  const raw = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
  return {
    sameEvent: raw.sameEvent === true,
    confidence: typeof raw.confidence === 'string' ? raw.confidence : '',
    note: typeof raw.note === 'string' ? raw.note : '',
  }
}

const MATCH_SYSTEM = `You decide whether a participant discovery claim refers to the same real-world event as a Perigon monitor event.
Use only the provided text. Return JSON only:
{"sameEvent": true|false, "confidence": "high|medium|low", "note": "at most 25 words"}`

function buildMatchPrompt(
  definition: EventDefinition,
  claim: NormalizedEvent,
  incident: CyberIncidentRow
): string {
  const orgNames = displayNamesFromIncidentRow(definition, incident.org_names_json, incident.keys_json)
  return [
    `Event type: ${definition.displayName}`,
    '',
    'Monitor event:',
    `- title: ${incident.primary_title}`,
    `- organizations: ${orgNames.join('; ') || incident.org_key}`,
    `- first seen: ${incident.first_seen_at}`,
    '',
    'Participant claim:',
    `- description: ${claim.shortDescription.slice(0, 2000)}`,
    `- citationUrls: ${claim.citationUrls.slice(0, 8).join(', ')}`,
    '',
    'Does the participant claim describe the same specific event as the monitor event (same victim/company and same announcement)?',
  ].join('\n')
}

async function gradeWithOpenAi(prompt: string): Promise<MatchJudgeVerdict> {
  const model = process.env.OPENAI_CYBER_MODEL?.trim() || 'gpt-5.5-2026-04-23'
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY ?? ''}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      reasoning: { effort: 'low' },
      input: [
        { role: 'system', content: MATCH_SYSTEM },
        { role: 'user', content: prompt },
      ],
    }),
  })
  const raw = (await response.json()) as { output_text?: string; output?: unknown[]; error?: unknown }
  if (!response.ok) {
    throw new Error(`OpenAI HTTP ${response.status}: ${JSON.stringify(raw.error ?? '').slice(0, 200)}`)
  }
  if (typeof raw.output_text === 'string') {
    return parseMatchJudgeJson(raw.output_text)
  }
  for (const item of raw.output ?? []) {
    if (typeof item === 'object' && item !== null && 'content' in item && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (typeof part === 'object' && part !== null && 'text' in part && typeof part.text === 'string') {
          return parseMatchJudgeJson(part.text)
        }
      }
    }
  }
  throw new Error('OpenAI returned no text')
}

async function gradeWithAnthropic(prompt: string): Promise<MatchJudgeVerdict> {
  const model = process.env.ANTHROPIC_CYBER_MODEL?.trim() || 'claude-sonnet-5-5'
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': process.env.ANTHROPIC_API_KEY ?? '',
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      max_tokens: 1024,
      system: MATCH_SYSTEM,
      messages: [{ role: 'user', content: prompt }],
    }),
  })
  const raw = (await response.json()) as {
    content?: Array<{ type?: string; text?: string }>
    error?: unknown
  }
  if (!response.ok) {
    throw new Error(`Anthropic HTTP ${response.status}: ${JSON.stringify(raw.error ?? '').slice(0, 200)}`)
  }
  const text = (raw.content ?? [])
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
  if (!text.trim()) {
    throw new Error('Anthropic returned no text')
  }
  return parseMatchJudgeJson(text)
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T | { error: string }> {
  try {
    return await fn()
  } catch (error) {
    try {
      return await fn()
    } catch (retryError) {
      return { error: error instanceof Error ? error.message : String(retryError) }
    }
  }
}

function isVerdict(value: MatchJudgeVerdict | { error: string }): value is MatchJudgeVerdict {
  return 'sameEvent' in value
}

export function matchJudgeConfigured(): boolean {
  return Boolean(process.env.OPENAI_API_KEY?.trim() && process.env.ANTHROPIC_API_KEY?.trim())
}

export async function consensusSameEvent(
  definition: EventDefinition,
  claim: NormalizedEvent,
  incident: CyberIncidentRow
): Promise<boolean | null> {
  const prompt = buildMatchPrompt(definition, claim, incident)
  const [openai, anthropic] = await Promise.all([
    withRetry(() => gradeWithOpenAi(prompt)),
    withRetry(() => gradeWithAnthropic(prompt)),
  ])
  if (!isVerdict(openai) || !isVerdict(anthropic)) {
    return null
  }
  if (openai.sameEvent !== anthropic.sameEvent) {
    return false
  }
  return openai.sameEvent
}
