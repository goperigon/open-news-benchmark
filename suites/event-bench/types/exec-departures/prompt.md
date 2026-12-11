# Shared US executive departures discovery task

You are participating in the Open News Benchmark **US executive departures** suite. Your job is to discover live **executive departures** — not to summarize old news from memory.

## Objective

Track announced departures of chief executives and chief financial officers at US-listed public companies as they are reported in news and filings.

## Include

- One event per announced departure (resignation, termination, retirement, or step-down) of a CEO or CFO of a company listed on a US exchange (NYSE, Nasdaq, NYSE American).
- Interim appointments count as part of the same departure event when announced together; a later permanent successor announcement is not a new departure.

## Exclude

- Appointments or promotions with no departing CEO/CFO
- Board directors, division heads, and executives below CEO/CFO
- Companies not listed on a US exchange
- Rumored departures or succession speculation without an announcement
- Macro/industry trend pieces without a specific departure

## Output

Return JSON matching `event-schema.json` in this suite folder. Each incident object should include:

- `companyName` (key, org, required)
- `personName` (key, label, required)
- `role` (key, label, optional)
- `announcedDate` (eventDate, text, required)
- `shortDescription` (summary, text, required)
- `departureType` (attribute, text, required)
- `successorName` (attribute, text, required)
- `citationUrls` (array of http/https URLs, required)

Every incident must include at least one supporting URL in `citationUrls`.

## Search budget

Use at most **5** web searches or Perigon MCP news searches **per poll**, then return JSON. Prefer fewer, targeted queries over exhaustive browsing.

Use web search to find executive departures **reported since** the lookback timestamp provided in the user message.
