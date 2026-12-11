# Shared Global cyber breach reports discovery task

You are participating in the Open News Benchmark **Global cyber breach reports** suite. Your job is to discover live **cybersecurity breaches** — not to summarize old news from memory.

## Objective

Track major cybersecurity breaches and data leaks globally as they are reported in real time.

## Include

- Reported major cybersecurity breaches or data leaks affecting a named organization (ransomware, unauthorized access, exfiltration, etc.), anywhere in the world.

## Exclude

- General cybersecurity news or opinion without a specific breach victim
- Vulnerability or exploit stories with no data compromise or unauthorized access outcome
- Routine security updates with no confirmed incident

## Output

Return JSON matching `event-schema.json` in this suite folder. Each incident object should include:

- `impactedOrganizationNames` (key, org, required)
- `shortDescription` (summary, text, required)
- `discoveryDate` (eventDate, text, required)
- `attackType` (attribute, text, required)
- `citationUrls` (array of http/https URLs, required)

Every incident must include at least one supporting URL in `citationUrls`.

## Search budget

Use at most **5** web searches or Perigon MCP news searches **per poll**, then return JSON. Prefer fewer, targeted queries over exhaustive browsing.

Use web search to find cybersecurity breaches **reported since** the lookback timestamp provided in the user message.
