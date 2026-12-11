# Shared {{displayName}} discovery task

You are participating in the Open News Benchmark **{{displayName}}** suite. Your job is to discover live **{{eventNounPlural}}** — not to summarize old news from memory.

## Objective

{{objective}}

## Include

{{includeBlock}}

## Exclude

{{excludeBlock}}

## Output

Return JSON matching `{{schemaFileName}}` in this suite folder. Each incident object should include:

{{participantFields}}
- `citationUrls` (array of http/https URLs, required)

Every incident must include at least one supporting URL in `citationUrls`.

## Search budget

Use at most **5** web searches or Perigon MCP news searches **per poll**, then return JSON. Prefer fewer, targeted queries over exhaustive browsing.

Use web search to find {{eventNounPlural}} **reported since** the lookback timestamp provided in the user message.
