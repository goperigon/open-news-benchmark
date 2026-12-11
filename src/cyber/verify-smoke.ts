import type { Database } from 'bun:sqlite'

import { allDiscoveryAdapters } from '../discovery/registry.ts'
import { verifyCyberPlumbing, type CyberPlumbingVerification } from './verify-plumbing.ts'

/** Official cyber-smoke lineup (no ablation search arm). */
export const CYBER_SMOKE_PARTICIPANT_IDS = [
  'perigon_monitor',
  'google_news_rss',
  'openai_websearch',
  'openai_perigon_mcp',
  'anthropic_websearch',
  'anthropic_perigon_mcp',
  'gemini_grounded',
] as const

function hasPerigonMcpKey(): boolean {
  return Boolean((process.env.PERIGON_MCP_API_KEY ?? process.env.PERIGON_API_KEY ?? '').trim())
}

function smokeMcpArmsRequired(): boolean {
  return (
    Boolean(process.env.OPENAI_API_KEY?.trim()) &&
    Boolean(process.env.ANTHROPIC_API_KEY?.trim()) &&
    hasPerigonMcpKey()
  )
}

/**
 * Stricter checks for `./scripts/run-cyber-smoke.sh`: current registry lineup,
 * no legacy search ablation, and MCP arms when LLM + Perigon keys are present.
 */
export function verifyCyberSmoke(db: Database, runId: string): CyberPlumbingVerification {
  const base = verifyCyberPlumbing(db, runId)
  const issues = [...base.issues]

  const registryIds = allDiscoveryAdapters().map((adapter) => adapter.id).sort()
  const expected = [...CYBER_SMOKE_PARTICIPANT_IDS].sort()
  if (registryIds.join(',') !== expected.join(',')) {
    issues.push(
      `Registry lineup mismatch. Expected [${expected.join(', ')}], got [${registryIds.join(', ')}].`,
    )
  }

  if (smokeMcpArmsRequired()) {
    for (const id of ['openai_perigon_mcp', 'anthropic_perigon_mcp'] as const) {
      if (!base.ranParticipants.includes(id)) {
        issues.push(
          `${id} must complete at least one successful poll when OPENAI_API_KEY, ANTHROPIC_API_KEY, and Perigon MCP credentials are set.`,
        )
      }
    }
  }

  return {
    ...base,
    ok: issues.length === 0,
    issues,
  }
}
