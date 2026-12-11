import { readFileSync } from 'node:fs'

import { getEventBenchContext, tryEventBenchContext } from '../event-bench/context.ts'
import { resolvePromptPath } from '../lib/event-paths.ts'
import { cyberBreachPromptPath } from '../lib/paths.ts'

export function loadEventTaskMarkdown(): string {
  const ctx = tryEventBenchContext()
  if (ctx) {
    return readFileSync(resolvePromptPath(ctx.slug), 'utf8')
  }
  return readFileSync(cyberBreachPromptPath(), 'utf8')
}

/** @deprecated */
export const loadCyberTaskMarkdown = loadEventTaskMarkdown

export function renderPromptTemplate(template: string, sinceIso: string, taskMarkdown: string): string {
  return template.replace('{{sinceIso}}', sinceIso).replace('{{taskMarkdown}}', taskMarkdown)
}
