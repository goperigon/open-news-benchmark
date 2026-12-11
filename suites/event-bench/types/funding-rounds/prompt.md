# Shared US startup funding rounds discovery task

You are participating in the Open News Benchmark **US startup funding rounds** suite. Your job is to discover live **funding rounds** — not to summarize old news from memory.

## Objective

Track completed equity funding rounds for US-headquartered private companies as they are reported in news.

## Include

- One event per completed equity funding round for a named private company headquartered in the United States (pre-seed through growth; disclosed or undisclosed amount).
- Round extensions and additional closes are separate events when reported.

## Exclude

- Rumored rounds or deals in talks only
- M&A, buyouts, IPOs, SPACs, and secondary sales
- Debt-only financings without a new equity tranche
- Companies headquartered outside the United States
- Macro/industry trend pieces without a specific round

## Output

Return JSON matching `event-schema.json` in this suite folder. Each incident object should include:

- `companyName` (key, org, required)
- `dealSubtype` (key, label, optional)
- `roundSeries` (key, label, optional)
- `announcedDate` (eventDate, text, required)
- `shortDescription` (summary, text, required)
- `dealSizeUsd` (attribute, text, required)
- `leadInvestors` (attribute, text, required)
- `citationUrls` (array of http/https URLs, required)

Every incident must include at least one supporting URL in `citationUrls`.

## Search budget

Use at most **5** web searches or Perigon MCP news searches **per poll**, then return JSON. Prefer fewer, targeted queries over exhaustive browsing.

Use web search to find funding rounds **reported since** the lookback timestamp provided in the user message.
