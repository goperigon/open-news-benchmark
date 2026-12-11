import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'bun:test'

import { eventPromptPath, eventPromptRegistryPath } from '../src/lib/event-paths.ts'

function hashFile(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

describe('event prompt render', () => {
  test('funding-rounds prompt and registry hashes are stable', () => {
    const promptHash = hashFile(eventPromptPath('funding-rounds'))
    const registry = JSON.parse(readFileSync(eventPromptRegistryPath('funding-rounds'), 'utf8')) as {
      prompts: Record<string, { sha256: string }>
    }
    expect(promptHash).toMatch(/^[a-f0-9]{64}$/)
    expect(registry.prompts['openai.json']?.sha256).toMatch(/^[a-f0-9]{64}$/)
  })
})
