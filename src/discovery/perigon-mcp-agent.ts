import { Client, StreamableHTTPClientTransport, type Tool } from '@modelcontextprotocol/client'

import { loadEventCostControls } from '../event-bench/cost-controls.ts'
import { httpUrlsInText } from '../event-bench/llm-reply.ts'

export const PERIGON_MCP_TOOL_ALLOWLIST = [
  'search_news_articles',
  'search_news_stories',
  'search_story_history',
  'search_vector_news',
  'search_companies',
  'get_company_news',
  'search_sources',
  'get_source_by_id',
  'search_topics',
  'get_top_topics',
  'get_top_companies',
  'get_top_entities',
] as const

export type PerigonMcpAllowlistedTool = (typeof PERIGON_MCP_TOOL_ALLOWLIST)[number]

/** @deprecated Prefer loadEventCostControls(); kept for tests that assert wiring. */
export function mcpMaxToolCallsPerPoll(): number {
  return loadEventCostControls().mcpMaxToolCallsPerPoll
}

/** @deprecated Prefer loadEventCostControls(). */
export function mcpMaxPollMs(): number {
  return loadEventCostControls().mcpMaxPollMs
}

/** @deprecated Prefer loadEventCostControls(). */
export function mcpMaxToolResultChars(): number {
  return loadEventCostControls().mcpMaxToolResultChars
}

export type McpBudgetExhaustedReason = 'tool_calls' | 'poll_ms' | 'token_pressure'

const SLIM_RESULT_MAX_ITEMS = 50

const ALLOWLIST_SET = new Set<string>(PERIGON_MCP_TOOL_ALLOWLIST)

export interface McpToolAuditEntry {
  name: string
  arguments: Record<string, unknown>
  durationMs: number
  isError: boolean
  resultChars: number
  urlCount: number
}

export interface PerigonMcpTransport {
  listTools(): Promise<Tool[]>
  callTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }>
  close(): Promise<void>
}

function perigonMcpApiKey(): string {
  return (process.env.PERIGON_MCP_API_KEY ?? process.env.PERIGON_API_KEY ?? '').trim()
}

export function perigonMcpEndpointUrl(): URL {
  const base = process.env.PERIGON_MCP_URL?.trim() || 'https://mcp.perigon.io/v1/mcp'
  const url = new URL(base)
  url.searchParams.set('tools', PERIGON_MCP_TOOL_ALLOWLIST.join(','))
  return url
}

function toolInputSchema(tool: Tool): Record<string, unknown> {
  const schema = tool.inputSchema
  if (typeof schema === 'object' && schema !== null) {
    return schema as Record<string, unknown>
  }
  return { type: 'object', properties: {} }
}

function mcpResultToText(result: unknown): { text: string; isError: boolean } {
  if (typeof result !== 'object' || result === null) {
    return { text: String(result ?? ''), isError: false }
  }
  const record = result as { isError?: boolean; content?: unknown[] }
  const isError = Boolean(record.isError)
  const parts: string[] = []
  if (Array.isArray(record.content)) {
    for (const block of record.content) {
      if (typeof block === 'object' && block !== null && 'type' in block && block.type === 'text') {
        if ('text' in block && typeof block.text === 'string') {
          parts.push(block.text)
        }
      }
    }
  }
  return { text: parts.join('\n'), isError }
}

function addNumericFields(totals: Record<string, number>, value: unknown, prefix: string): void {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return
  }
  for (const [key, field] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof field === 'number' && Number.isFinite(field)) {
      totals[path] = (totals[path] ?? 0) + field
    } else {
      addNumericFields(totals, field, path)
    }
  }
}

function pickSlimItem(record: Record<string, unknown>): Record<string, string> | null {
  const title =
    typeof record.title === 'string'
      ? record.title
      : typeof record.name === 'string'
        ? record.name
        : typeof record.shortDescription === 'string'
          ? record.shortDescription
          : undefined
  const url =
    typeof record.url === 'string'
      ? record.url
      : typeof record.link === 'string'
        ? record.link
        : undefined
  const pubDate =
    typeof record.pubDate === 'string'
      ? record.pubDate
      : typeof record.publishedAt === 'string'
        ? record.publishedAt
        : typeof record.publishDate === 'string'
          ? record.publishDate
          : undefined
  if (!title && !url) {
    return null
  }
  const slim: Record<string, string> = {}
  if (title) {
    slim.title = title
  }
  if (url) {
    slim.url = url
  }
  if (pubDate) {
    slim.pubDate = pubDate
  }
  return slim
}

function extractSlimResultItems(parsed: unknown): Record<string, string>[] {
  let rows: unknown[] = []
  if (Array.isArray(parsed)) {
    rows = parsed
  } else if (typeof parsed === 'object' && parsed !== null) {
    const obj = parsed as Record<string, unknown>
    if (Array.isArray(obj.results)) {
      rows = obj.results
    } else if (Array.isArray(obj.articles)) {
      rows = obj.articles
    } else if (Array.isArray(obj.data)) {
      rows = obj.data
    }
  }
  const slim: Record<string, string>[] = []
  for (const row of rows) {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) {
      continue
    }
    const item = pickSlimItem(row as Record<string, unknown>)
    if (item) {
      slim.push(item)
    }
    if (slim.length >= SLIM_RESULT_MAX_ITEMS) {
      break
    }
  }
  return slim
}

const TAGGED_KEEP_FIELDS = new Set([
  'URL',
  'Description',
  'Pub Date',
  'Source',
  'Language',
  'Country',
  'Companies',
  'Places',
  'Locations',
  'Summary',
  'Created At',
  'Updated At',
  'Articles',
  'Top Companies',
  'Top Locations',
  'Top Countries',
])

const TAGGED_FIELD_MAX_CHARS = 300

const TAGGED_EMPTY_VALUES = new Set(['', 'N/A', 'undefined'])

/** Perigon MCP returns `<article …>` / `<news_story …>` blocks of `Field: value` lines. */
function slimTaggedMcpText(text: string): string | null {
  if (!/<(article|news_story)\s/.test(text)) {
    return null
  }
  const kept: string[] = []
  let inArticle = false
  let articleKeptDescription = false
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.startsWith('<article')) {
      inArticle = true
      articleKeptDescription = false
      kept.push(trimmed)
      continue
    }
    if (trimmed === '</article>') {
      inArticle = false
      articleKeptDescription = false
      kept.push(trimmed)
      continue
    }
    if (trimmed.startsWith('<') || trimmed.startsWith('Got ')) {
      kept.push(trimmed)
      continue
    }
    const field = /^([A-Z][A-Za-z /()]*?): ?(.*)$/.exec(trimmed)
    if (!field) {
      continue
    }
    const [, key = '', value = ''] = field
    if (TAGGED_EMPTY_VALUES.has(value.trim())) {
      continue
    }
    if (key === 'Content') {
      if (inArticle && !articleKeptDescription) {
        const bounded =
          value.length > TAGGED_FIELD_MAX_CHARS
            ? `${value.slice(0, TAGGED_FIELD_MAX_CHARS)}…`
            : value
        kept.push(`Content: ${bounded}`)
      }
      continue
    }
    if (!TAGGED_KEEP_FIELDS.has(key)) {
      continue
    }
    if (key === 'Description') {
      articleKeptDescription = true
    }
    const bounded =
      value.length > TAGGED_FIELD_MAX_CHARS ? `${value.slice(0, TAGGED_FIELD_MAX_CHARS)}…` : value
    kept.push(`${key}: ${bounded}`)
  }
  return kept.join('\n')
}

/** Compact tool payloads before char cap (symmetric across MCP arms). */
export function slimMcpToolResultText(text: string, _toolName: string): string {
  const trimmed = text.trim()
  if (trimmed.length === 0) {
    return text
  }
  const tagged = slimTaggedMcpText(trimmed)
  if (tagged !== null) {
    return tagged
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    const items = extractSlimResultItems(parsed)
    if (items.length === 0) {
      return text
    }
    return JSON.stringify({ results: items })
  } catch {
    return text
  }
}

function boundToolResultText(text: string): string {
  const maxChars = loadEventCostControls().mcpMaxToolResultChars
  if (text.length <= maxChars) {
    return text
  }
  const suffix = `\n\n[truncated: ${text.length - maxChars} characters omitted]`
  return text.slice(0, maxChars - suffix.length) + suffix
}

export class PerigonMcpSession {
  readonly audit: McpToolAuditEntry[] = []
  readonly usageTotals: Record<string, number> = {}
  private providerTurns = 0
  private toolCallsUsed = 0
  private readonly allowlistedTools: Tool[]
  private pollStartedMs: number | null = null

  constructor(
    private readonly transport: PerigonMcpTransport,
    tools: Tool[],
  ) {
    this.allowlistedTools = tools.filter((tool) => ALLOWLIST_SET.has(tool.name))
    for (const name of PERIGON_MCP_TOOL_ALLOWLIST) {
      if (!this.allowlistedTools.some((tool) => tool.name === name)) {
        throw new Error(`Perigon MCP session missing allowlisted tool: ${name}`)
      }
    }
  }

  beginPoll(pollStartedMs: number): void {
    this.pollStartedMs = pollStartedMs
  }

  get remainingToolCalls(): number {
    const max = loadEventCostControls().mcpMaxToolCallsPerPoll
    return Math.max(0, max - this.toolCallsUsed)
  }

  get toolCallsUsedCount(): number {
    return this.toolCallsUsed
  }

  get providerTurnCount(): number {
    return this.providerTurns
  }

  tokenPressure(): number {
    const t = this.usageTotals
    return (
      (t.input_tokens ?? 0) +
      (t.cache_creation_input_tokens ?? 0) +
      (t.cache_read_input_tokens ?? 0)
    )
  }

  tokenPressureExceeded(): boolean {
    return this.tokenPressure() >= loadEventCostControls().mcpMaxTokenPressurePerPoll
  }

  pollMsExceeded(): boolean {
    if (this.pollStartedMs === null) {
      return false
    }
    return performance.now() - this.pollStartedMs >= loadEventCostControls().mcpMaxPollMs
  }

  withinPollBudget(): boolean {
    return !this.pollMsExceeded() && !this.tokenPressureExceeded()
  }

  budgetExhaustedReason(): McpBudgetExhaustedReason | null {
    if (this.tokenPressureExceeded()) {
      return 'token_pressure'
    }
    if (this.pollMsExceeded()) {
      return 'poll_ms'
    }
    if (this.toolCallsUsed >= loadEventCostControls().mcpMaxToolCallsPerPoll) {
      return 'tool_calls'
    }
    return null
  }

  /** Sums `usage` from every provider response in the poll, not just the last turn. */
  recordProviderResponse(raw: unknown): void {
    this.providerTurns += 1
    if (typeof raw === 'object' && raw !== null && 'usage' in raw) {
      addNumericFields(this.usageTotals, raw.usage, '')
    }
  }

  isToolAllowlisted(name: string): boolean {
    return ALLOWLIST_SET.has(name)
  }

  openAiFunctionTools(): Array<{
    type: 'function'
    name: string
    description: string
    parameters: Record<string, unknown>
    strict: boolean
  }> {
    return this.allowlistedTools.map((tool) => ({
      type: 'function' as const,
      name: tool.name,
      description: tool.description ?? tool.name,
      parameters: toolInputSchema(tool),
      strict: false,
    }))
  }

  anthropicClientTools(): Array<{
    name: string
    description: string
    input_schema: Record<string, unknown>
  }> {
    return this.allowlistedTools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? tool.name,
      input_schema: toolInputSchema(tool),
    }))
  }

  toolBudgetErrorMessage(): string {
    if (this.tokenPressureExceeded()) {
      return 'Error: MCP token pressure budget exhausted for this poll.'
    }
    return 'Error: MCP tool budget exhausted for this poll.'
  }

  async executeTool(name: string, args: Record<string, unknown>): Promise<string> {
    const started = performance.now()
    if (!this.isToolAllowlisted(name)) {
      const durationMs = performance.now() - started
      const message = `Error: tool "${name}" is not allowlisted for this benchmark participant.`
      this.audit.push({
        name,
        arguments: args,
        durationMs,
        isError: true,
        resultChars: message.length,
        urlCount: 0,
      })
      return message
    }
    if (!this.withinPollBudget() || this.remainingToolCalls <= 0) {
      const durationMs = performance.now() - started
      const message = this.toolBudgetErrorMessage()
      this.audit.push({
        name,
        arguments: args,
        durationMs,
        isError: true,
        resultChars: message.length,
        urlCount: 0,
      })
      return message
    }
    this.toolCallsUsed += 1
    try {
      const { text, isError } = await this.transport.callTool(name, args)
      const slimmed = slimMcpToolResultText(text, name)
      const bounded = boundToolResultText(slimmed)
      const durationMs = performance.now() - started
      this.audit.push({
        name,
        arguments: args,
        durationMs,
        isError,
        resultChars: bounded.length,
        urlCount: httpUrlsInText(bounded).length,
      })
      return bounded
    } catch (error) {
      const durationMs = performance.now() - started
      const message = error instanceof Error ? error.message : String(error)
      this.audit.push({
        name,
        arguments: args,
        durationMs,
        isError: true,
        resultChars: message.length,
        urlCount: 0,
      })
      return `Error: ${message}`
    }
  }

  async close(): Promise<void> {
    await this.transport.close()
  }
}

class LivePerigonMcpTransport implements PerigonMcpTransport {
  constructor(private readonly client: Client) {}

  async listTools(): Promise<Tool[]> {
    const result = await this.client.listTools()
    return result.tools.filter((tool) => ALLOWLIST_SET.has(tool.name))
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const result = await this.client.callTool({ name, arguments: args })
    return mcpResultToText(result)
  }

  async close(): Promise<void> {
    await this.client.close()
  }
}

export type PerigonMcpClientInfo = {
  name: string
  version?: string
}

export async function connectPerigonMcpSession(options?: {
  transport?: PerigonMcpTransport
  /** MCP initialize `clientInfo` — becomes `x-perigon-mcp-client` on Perigon API calls (host app, not this repo). */
  clientInfo?: PerigonMcpClientInfo
}): Promise<PerigonMcpSession> {
  if (options?.transport) {
    const tools = await options.transport.listTools()
    const filtered = tools.filter((tool) => ALLOWLIST_SET.has(tool.name))
    return new PerigonMcpSession(options.transport, filtered)
  }
  const apiKey = perigonMcpApiKey()
  if (!apiKey) {
    throw new Error('PERIGON_MCP_API_KEY or PERIGON_API_KEY is required for Perigon MCP participants')
  }
  const clientInfo = options?.clientInfo ?? { name: 'open-news-benchmark', version: '0.0.0' }
  const client = new Client(
    { name: clientInfo.name, version: clientInfo.version ?? '0.0.0' },
    { capabilities: {} },
  )
  const transport = new StreamableHTTPClientTransport(perigonMcpEndpointUrl(), {
    authProvider: { token: async () => apiKey },
  })
  await client.connect(transport)
  const live = new LivePerigonMcpTransport(client)
  const tools = await live.listTools()
  return new PerigonMcpSession(live, tools)
}

export function parseToolArguments(raw: string): Record<string, unknown> {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(trimmed)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return {}
  } catch {
    return {}
  }
}

export function compactMcpRawPayload(input: {
  providerRaw: unknown
  session: PerigonMcpSession
  finalText: string
}): unknown {
  return {
    finalText: input.finalText.slice(0, 12_000),
    mcp: {
      toolCallsUsed: input.session.toolCallsUsedCount,
      providerTurns: input.session.providerTurnCount,
      usageTotals: input.session.usageTotals,
      tokenPressureAtEnd: input.session.tokenPressure(),
      budgetExhaustedReason: input.session.budgetExhaustedReason(),
      audit: input.session.audit,
    },
    provider: input.providerRaw,
  }
}
