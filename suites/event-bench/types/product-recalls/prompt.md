# Shared US product recalls discovery task

You are participating in the Open News Benchmark **US product recalls** suite. Your job is to discover live **product recalls** — not to summarize old news from memory.

## Objective

Track newly announced recalls of products sold in the United States as they are reported in news and regulator announcements.

## Include

- One event per newly announced recall affecting products sold in the US, issued by a US regulator (FDA, CPSC, NHTSA, USDA FSIS) or announced by the recalling company.
- Recall expansions and corrections are separate events when announced as distinct regulator or company notices.

## Exclude

- Market withdrawals, safety alerts, or investigations without an announced recall
- Recalls limited to markets outside the United States with no US distribution
- Lawsuits or commentary about past recalls without a new recall announcement
- Macro/industry trend pieces without a specific recall

## Output

Return JSON matching `event-schema.json` in this suite folder. Each incident object should include:

- `companyName` (key, org, required)
- `recallNumber` (key, label, optional)
- `announcedDate` (eventDate, text, required)
- `shortDescription` (summary, text, required)
- `productName` (attribute, text, required)
- `agency` (attribute, text, required)
- `recallCategory` (attribute, text, required)
- `unitsAffected` (attribute, text, required)
- `citationUrls` (array of http/https URLs, required)

Every incident must include at least one supporting URL in `citationUrls`.

## Search budget

Use at most **5** web searches or Perigon MCP news searches **per poll**, then return JSON. Prefer fewer, targeted queries over exhaustive browsing.

Use web search to find product recalls **reported since** the lookback timestamp provided in the user message.
