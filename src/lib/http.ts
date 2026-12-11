export const BENCH_USER_AGENT =
  'OpenNewsBenchmark/0.1 (+https://github.com/goperigon/open-news-benchmark)'

export interface TextResponse {
  status: number
  ok: boolean
  text: string
  finalUrl: string
  retryAfterMs?: number
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) {
    return undefined
  }
  const seconds = Number(header.trim())
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.round(seconds * 1000)
  }
  const dateMs = Date.parse(header)
  if (!Number.isNaN(dateMs)) {
    const delta = dateMs - Date.now()
    return delta > 0 ? delta : undefined
  }
  return undefined
}

/** Returns null when the request itself fails (network error or timeout). */
export async function fetchText(url: string, timeoutMs = 15_000): Promise<TextResponse | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'User-Agent': BENCH_USER_AGENT,
        Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html',
      },
    })
    const text = await response.text()
    const retryAfterMs = parseRetryAfterMs(response.headers.get('retry-after'))
    return { status: response.status, ok: response.ok, text, finalUrl: response.url || url, retryAfterMs }
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}
