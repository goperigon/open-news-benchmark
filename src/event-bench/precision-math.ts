export function wilsonInterval(bad: number, n: number, z = 1.96): [number, number] {
  if (n === 0) {
    return [0, 0]
  }
  const p = bad / n
  const denom = 1 + (z * z) / n
  const centre = p + (z * z) / (2 * n)
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))
  return [Math.max(0, (centre - margin) / denom), Math.min(1, (centre + margin) / denom)]
}

/** Wilson interval for a proportion of successes (not bad rate). */
export function wilsonSuccessInterval(success: number, n: number, z = 1.96): [number, number] {
  if (n === 0) {
    return [0, 0]
  }
  const bad = n - success
  const badCi = wilsonInterval(bad, n, z)
  return [1 - badCi[1], 1 - badCi[0]]
}

export function f1Score(precision: number | null, recall: number | null): number | null {
  if (precision === null || recall === null || precision + recall === 0) {
    return null
  }
  return (2 * precision * recall) / (precision + recall)
}