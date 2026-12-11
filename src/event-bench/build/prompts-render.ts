import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

import { loadEventDefinition } from '../../lib/load-event-definition.ts'
import {
  eventPromptPath,
  eventPromptRegistryPath,
  eventPromptsDir,
  eventPromptTemplatePath,
  eventSchemaPath,
  eventSharedPromptsDir,
} from '../../lib/event-paths.ts'

function hashFile(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export function renderEventPrompts(slug: string): void {
  const definition = loadEventDefinition(slug)
  const template = readFileSync(eventPromptTemplatePath(), 'utf8')
  const includeBlock = definition.include.map((line) => `- ${line}`).join('\n')
  const excludeBlock = definition.exclude.map((line) => `- ${line}`).join('\n')
  const participantFields = Object.entries(definition.fields)
    .filter(([, field]) => field.role !== 'summary' || field.participantField)
    .map(([name, field]) => {
      const outName = field.participantField ?? name
      const req = field.required !== false ? 'required' : 'optional'
      return `- \`${outName}\` (${field.role}, ${field.kind ?? 'text'}, ${req})`
    })
    .join('\n')

  const promptMd = template
    .replaceAll('{{displayName}}', definition.displayName)
    .replaceAll('{{eventNounSingular}}', definition.eventNoun.singular)
    .replaceAll('{{eventNounPlural}}', definition.eventNoun.plural)
    .replaceAll('{{objective}}', definition.objective)
    .replaceAll('{{includeBlock}}', includeBlock)
    .replaceAll('{{excludeBlock}}', excludeBlock)
    .replaceAll('{{participantFields}}', participantFields)
    .replaceAll('{{schemaFileName}}', 'event-schema.json')

  writeFileSync(eventPromptPath(slug), promptMd, 'utf8')

  const eventSchema = {
    description: `Participant output for ${definition.displayName}`,
    response: {
      incidents: [
        {
          ...Object.fromEntries(
            Object.entries(definition.fields).map(([name, field]) => [
              field.participantField ?? name,
              `${field.role}${field.kind ? ` (${field.kind})` : ''}`,
            ])
          ),
          citationUrls: ['https://example.com/supporting-article'],
        },
      ],
    },
  }
  writeFileSync(eventSchemaPath(slug), `${JSON.stringify(eventSchema, null, 2)}\n`, 'utf8')

  mkdirSync(eventPromptsDir(slug), { recursive: true })
  const sharedDir = eventSharedPromptsDir()
  for (const file of readdirSync(sharedDir)) {
    if (!file.endsWith('.json')) {
      continue
    }
    const src = readFileSync(join(sharedDir, file), 'utf8')
    const replaced = src
      .replaceAll('cybersecurity incidents', definition.eventNoun.plural)
      .replaceAll('cybersecurity incident', definition.eventNoun.singular)
      .replaceAll('Cybersecurity', definition.displayName)
    writeFileSync(join(eventPromptsDir(slug), file), replaced, 'utf8')
  }

  const registry: {
    frozenAt: string
    note: string
    prompts: Record<string, { sha256: string; defaultModel?: string; modelEnv?: string }>
  } = {
    frozenAt: new Date().toISOString().slice(0, 10),
    note: `Rendered for ${slug}`,
    prompts: {},
  }
  for (const file of readdirSync(eventPromptsDir(slug))) {
    if (!file.endsWith('.json') || file === 'registry.json') {
      continue
    }
    const path = join(eventPromptsDir(slug), file)
    const raw = JSON.parse(readFileSync(path, 'utf8')) as {
      defaultModel?: string
      modelEnv?: string
    }
    registry.prompts[file] = {
      sha256: hashFile(path),
      defaultModel: raw.defaultModel,
      modelEnv: raw.modelEnv,
    }
  }
  writeFileSync(eventPromptRegistryPath(slug), `${JSON.stringify(registry, null, 2)}\n`, 'utf8')
}
