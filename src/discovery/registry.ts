import { createAnthropicPerigonMcpDiscoveryAdapter } from './anthropic-perigon-mcp.ts'
import { createAnthropicWebsearchDiscoveryAdapter } from './anthropic-websearch.ts'
import { createGeminiGroundedDiscoveryAdapter } from './gemini-grounded.ts'
import { createGoogleNewsBaselineDiscoveryAdapter } from './google-news-cyber.ts'
import { createOpenAiPerigonMcpDiscoveryAdapter } from './openai-perigon-mcp.ts'
import { createOpenAiWebsearchDiscoveryAdapter } from './openai-websearch.ts'
import { createPerigonMonitorDiscoveryAdapter } from './perigon-monitor.ts'
import type { DiscoveryAdapter } from './types.ts'

export function allDiscoveryAdapters(): DiscoveryAdapter[] {
  return [
    createPerigonMonitorDiscoveryAdapter(),
    createGoogleNewsBaselineDiscoveryAdapter(),
    createOpenAiWebsearchDiscoveryAdapter(),
    createOpenAiPerigonMcpDiscoveryAdapter(),
    createAnthropicWebsearchDiscoveryAdapter(),
    createAnthropicPerigonMcpDiscoveryAdapter(),
    createGeminiGroundedDiscoveryAdapter(),
  ]
}

export function configuredDiscoveryAdapters(): DiscoveryAdapter[] {
  return allDiscoveryAdapters().filter((adapter) => adapter.isConfigured())
}
