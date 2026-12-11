import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { REPO_ROOT } from './paths.ts'

export function eventBenchRoot(): string {
  return join(REPO_ROOT, 'suites', 'event-bench')
}

export function eventHarnessConfigPath(): string {
  return join(eventBenchRoot(), 'harness.json')
}

export function eventTypeDir(slug: string): string {
  return join(eventBenchRoot(), 'types', slug)
}

export function eventDefinitionPath(slug: string): string {
  return join(eventTypeDir(slug), 'definition.json')
}

export function eventMonitorPath(slug: string): string {
  return join(eventTypeDir(slug), 'perigon-monitor.json')
}

export function eventPanelPath(slug: string): string {
  return join(eventTypeDir(slug), 'panel.json')
}

export function eventPanelProposedPath(slug: string): string {
  return join(eventTypeDir(slug), 'panel.proposed.json')
}

export function eventPanelReportPath(slug: string): string {
  return join(eventTypeDir(slug), 'panel-report.md')
}

export function eventCalibrationPath(slug: string): string {
  return join(eventTypeDir(slug), 'calibration.json')
}

export function eventPromptPath(slug: string): string {
  return join(eventTypeDir(slug), 'prompt.md')
}

export function eventSchemaPath(slug: string): string {
  return join(eventTypeDir(slug), 'event-schema.json')
}

export function eventPromptsDir(slug: string): string {
  return join(eventTypeDir(slug), 'prompts')
}

export function eventPromptRegistryPath(slug: string): string {
  return join(eventPromptsDir(slug), 'registry.json')
}

export function eventPromptTemplatePath(): string {
  return join(eventBenchRoot(), 'prompt-template.md')
}

export function eventSharedPromptsDir(): string {
  return join(eventBenchRoot(), 'prompts')
}

export function eventSuiteId(slug: string): string {
  return `event:${slug}`
}

/** Legacy cyber-breach paths when type dir is missing. */
export function legacyCyberTypeDir(): string {
  return join(REPO_ROOT, 'suites', 'cyber-breach')
}

export function resolveTypeDir(slug: string): string {
  const modern = eventTypeDir(slug)
  if (existsSync(eventDefinitionPath(slug))) {
    return modern
  }
  if (slug === 'cyber-breach') {
    return legacyCyberTypeDir()
  }
  return modern
}

export function resolveMonitorPath(slug: string): string {
  const modern = eventMonitorPath(slug)
  if (existsSync(modern)) {
    return modern
  }
  if (slug === 'cyber-breach') {
    return join(legacyCyberTypeDir(), 'perigon-monitor.json')
  }
  return modern
}

export function resolvePanelPath(slug: string): string {
  const modern = eventPanelPath(slug)
  if (existsSync(modern)) {
    return modern
  }
  if (slug === 'cyber-breach') {
    return join(legacyCyberTypeDir(), 'panel.json')
  }
  return modern
}

export function resolvePromptPath(slug: string): string {
  const modern = eventPromptPath(slug)
  if (existsSync(modern)) {
    return modern
  }
  if (slug === 'cyber-breach') {
    return join(legacyCyberTypeDir(), 'prompt.md')
  }
  return modern
}

export function resolvePromptsDir(slug: string): string {
  const modern = eventPromptsDir(slug)
  if (existsSync(modern)) {
    return modern
  }
  if (slug === 'cyber-breach') {
    return join(legacyCyberTypeDir(), 'prompts')
  }
  return modern
}

export function resolveHarnessConfigPath(): string {
  if (existsSync(eventHarnessConfigPath())) {
    return eventHarnessConfigPath()
  }
  return join(legacyCyberTypeDir(), 'config.json')
}
