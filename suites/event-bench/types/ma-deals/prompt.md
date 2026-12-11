# Shared US mergers and acquisitions discovery task

You are participating in the Open News Benchmark **US mergers and acquisitions** suite. Your job is to discover live **M&A deals** — not to summarize old news from memory.

## Objective

Track announced or completed mergers and acquisitions involving named US companies as they are reported in news.

## Include

- One event per announced or completed acquisition, merger, buyout, majority-stake purchase, or material asset sale where a named US company is buyer, seller, or target.
- Follow-on closings are separate events when reported as distinct news from signing.

## Exclude

- Rumored or in-talks deals without a named transaction
- IPOs, SPAC listings, and routine funding rounds without change of control
- Macro/industry trend pieces without a specific transaction
- Companies headquartered outside the United States unless a US HQ company is a named principal party

## Output

Return JSON matching `event-schema.json` in this suite folder. Each incident object should include:

- `companyName` (key, org, required)
- `dealSubtype` (key, label, optional)
- `announcedDate` (eventDate, text, required)
- `shortDescription` (summary, text, required)
- `dealSizeUsd` (attribute, text, required)
- `acquirerName` (attribute, text, required)
- `citationUrls` (array of http/https URLs, required)

Every incident must include at least one supporting URL in `citationUrls`.

## Search budget

Use at most **5** web searches or Perigon MCP news searches **per poll**, then return JSON. Prefer fewer, targeted queries over exhaustive browsing.

Use web search to find M&A deals **reported since** the lookback timestamp provided in the user message.
