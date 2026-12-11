import type { Database } from 'bun:sqlite'

import { allDiscoveryAdapters } from '../discovery/registry.ts'
import type { DiscoveryAdapter } from '../discovery/types.ts'
import { mcpMaxPollMs, PERIGON_MCP_TOOL_ALLOWLIST } from '../discovery/perigon-mcp-agent.ts'
import { listCyberClaims, listCyberPolls } from '../store/cyber-db.ts'
import { getRun } from '../store/db.ts'

const MCP_PARTICIPANTS = new Set(['openai_perigon_mcp', 'anthropic_perigon_mcp'])
const ALLOWLIST = new Set<string>(PERIGON_MCP_TOOL_ALLOWLIST)
const FORBIDDEN_PARTICIPANTS = new Set(['perigon_search'])

const PARTICIPANT_MODEL_ENV: Record<string, string> = {
  openai_websearch: 'OPENAI_CYBER_MODEL',
  openai_perigon_mcp: 'OPENAI_CYBER_MODEL',
  anthropic_websearch: 'ANTHROPIC_CYBER_MODEL',
  anthropic_perigon_mcp: 'ANTHROPIC_CYBER_MODEL',
  gemini_grounded: 'GEMINI_CYBER_MODEL',
}

function modelFromPayload(payloadJson: string): string | null {
  try {
    const payload: unknown = JSON.parse(payloadJson)
    if (typeof payload !== 'object' || payload === null) {
      return null
    }
    const record = payload as Record<string, unknown>
    if (typeof record.modelVersion === 'string' && record.modelVersion.trim().length > 0) {
      return record.modelVersion.trim()
    }
    if (typeof record.model === 'string' && record.model.trim().length > 0) {
      return record.model.trim()
    }
    const provider = record.provider
    if (typeof provider === 'object' && provider !== null && 'model' in provider) {
      const providerModel = (provider as Record<string, unknown>).model
      if (typeof providerModel === 'string' && providerModel.trim().length > 0) {
        return providerModel.trim()
      }
    }
    return null
  } catch {
    return null
  }
}

function modelsCompatible(requested: string, actual: string): boolean {
  const req = requested.trim().toLowerCase()
  const act = actual.trim().toLowerCase()
  return act === req || act.startsWith(`${req}-`)
}

interface McpAuditEntry {
  name?: string
}

function mcpAuditFromPayload(payloadJson: string): McpAuditEntry[] {
  try {
    const payload: unknown = JSON.parse(payloadJson)
    if (typeof payload !== 'object' || payload === null) {
      return []
    }
    const mcp = 'mcp' in payload ? payload.mcp : undefined
    if (typeof mcp !== 'object' || mcp === null || !('audit' in mcp) || !Array.isArray(mcp.audit)) {
      return []
    }
    return mcp.audit.filter((entry): entry is McpAuditEntry => typeof entry === 'object' && entry !== null)
  } catch {
    return []
  }
}

export interface CyberPlumbingVerification {
  ok: boolean
  issues: string[]
  configuredParticipants: string[]
  ranParticipants: string[]
}

export function verifyCyberPlumbing(
  db: Database,
  runId: string,
  adapters: readonly DiscoveryAdapter[] = allDiscoveryAdapters(),
): CyberPlumbingVerification {
  const issues: string[] = []
  const run = getRun(db, runId)
  if (!run) {
    return { ok: false, issues: [`Run not found: ${runId}`], configuredParticipants: [], ranParticipants: [] }
  }
  if (run.ended_at === null) {
    issues.push('Run has not finished (ended_at is null)')
  }

  const polls = listCyberPolls(db, runId)
  const claims = listCyberClaims(db, runId)
  const pollsByParticipant = new Map<string, typeof polls>()
  for (const poll of polls) {
    if (FORBIDDEN_PARTICIPANTS.has(poll.participant_id)) {
      issues.push(`Forbidden participant polled: ${poll.participant_id}`)
    }
    const bucket = pollsByParticipant.get(poll.participant_id) ?? []
    bucket.push(poll)
    pollsByParticipant.set(poll.participant_id, bucket)
  }

  const configuredParticipants: string[] = []
  const ranParticipants: string[] = []

  for (const adapter of adapters) {
    const participantPolls = pollsByParticipant.get(adapter.id) ?? []
    if (!adapter.isConfigured()) {
      if (participantPolls.length > 0) {
        issues.push(`${adapter.id} is not configured but has ${participantPolls.length} poll row(s)`)
      }
      continue
    }
    configuredParticipants.push(adapter.id)
    if (participantPolls.length === 0) {
      issues.push(`Configured participant ${adapter.id} has no poll rows`)
      continue
    }
    const errors = participantPolls.filter((poll) => poll.status === 'skipped_error')
    if (errors.length > 0) {
      const sample = errors[0]?.error ?? 'unknown error'
      issues.push(`${adapter.id} has skipped_error (${errors.length} poll(s)): ${sample.slice(0, 200)}`)
    }
    const ran = participantPolls.filter((poll) => poll.status === 'ran')
    if (ran.length === 0) {
      issues.push(`${adapter.id} has no successful (ran) polls`)
      continue
    }
    ranParticipants.push(adapter.id)

    const participantClaims = claims.filter((claim) => claim.participant_id === adapter.id && claim.status === 'ran')
    const modelEnv = PARTICIPANT_MODEL_ENV[adapter.id]
    const requestedModel = modelEnv ? process.env[modelEnv]?.trim() : undefined
    if (requestedModel && participantClaims.length > 0) {
      const actualModel = participantClaims
        .map((claim) => modelFromPayload(claim.payload_json))
        .find((m): m is string => m !== null)
      if (actualModel && !modelsCompatible(requestedModel, actualModel)) {
        issues.push(
          `${adapter.id} model mismatch: requested ${requestedModel} (${modelEnv}), provider returned ${actualModel}`,
        )
      }
    }

    if (adapter.id === 'google_news_rss') {
      const totalReported = ran.reduce((sum, poll) => sum + poll.claim_count, 0)
      if (totalReported > 0 && participantClaims.length > 0) {
        const hasHeadline = participantClaims.some((claim) => {
          try {
            const norm = JSON.parse(claim.normalized_json) as Record<string, unknown>
            return typeof norm.shortDescription === 'string' && norm.shortDescription.trim().length > 0
          } catch {
            return false
          }
        })
        if (!hasHeadline) {
          issues.push('google_news_rss stored claims have no shortDescription headline text for matching')
        }
      }
    }

    if (MCP_PARTICIPANTS.has(adapter.id)) {
      const mcpParticipantClaims = claims.filter((claim) => claim.participant_id === adapter.id)
      const payloadClaim = mcpParticipantClaims.find((claim) => claim.payload_json.includes('"mcp"'))
      if (!payloadClaim) {
        issues.push(`${adapter.id} ran but no MCP audit payload was stored`)
      } else {
        try {
          const payload: unknown = JSON.parse(payloadClaim.payload_json)
          const mcp =
            typeof payload === 'object' && payload !== null && 'mcp' in payload ? payload.mcp : undefined
          if (typeof mcp !== 'object' || mcp === null || !('tokenPressureAtEnd' in mcp)) {
            issues.push(`${adapter.id} MCP payload missing tokenPressureAtEnd (cost-control audit field)`)
          }
        } catch {
          issues.push(`${adapter.id} MCP payload is not valid JSON`)
        }
        const audit = mcpAuditFromPayload(payloadClaim.payload_json)
        for (const entry of audit) {
          const name = entry.name
          if (typeof name === 'string' && !ALLOWLIST.has(name)) {
            issues.push(`${adapter.id} recorded non-allowlisted MCP tool: ${name}`)
          }
        }
        const providerRaw = payloadClaim.payload_json
        if (providerRaw.includes('web_search_preview') || providerRaw.includes('web_search_20250305')) {
          issues.push(`${adapter.id} raw payload references native web search tools`)
        }
      }
      for (const poll of ran) {
        const maxPollMs = mcpMaxPollMs()
        if (poll.response_ms > maxPollMs + 60_000) {
          issues.push(
            `${adapter.id} poll exceeded MCP budget (${poll.response_ms}ms > ${maxPollMs}ms + 60s grace)`,
          )
        }
      }
    }
  }

  return {
    ok: issues.length === 0,
    issues,
    configuredParticipants,
    ranParticipants,
  }
}
