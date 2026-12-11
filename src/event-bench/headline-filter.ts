export function titleMatchesHeadlineKeywords(title: string, keywords: readonly string[]): boolean {
  if (keywords.length === 0) {
    return true
  }
  const lower = title.toLowerCase()
  return keywords.some((keyword) => lower.includes(keyword.toLowerCase()))
}
