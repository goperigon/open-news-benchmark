import { readFileSync } from 'node:fs'

import { EventDefinitionSchema, type EventDefinition } from '../schema/event-definition.ts'
import { EventHarnessConfigSchema, type EventHarnessConfig } from '../schema/event-harness.ts'
import { PanelFileSchema, type PanelFile } from '../schema/panel.ts'
import {
  eventDefinitionPath,
  resolveHarnessConfigPath,
  resolveMonitorPath,
  resolvePanelPath,
} from './event-paths.ts'

export function loadEventDefinition(slug: string): EventDefinition {
  const raw = JSON.parse(readFileSync(eventDefinitionPath(slug), 'utf8')) as unknown
  return EventDefinitionSchema.parse(raw)
}

export function loadEventHarnessConfig(): EventHarnessConfig {
  const raw = JSON.parse(readFileSync(resolveHarnessConfigPath(), 'utf8')) as unknown
  return EventHarnessConfigSchema.parse(raw)
}

export function loadEventPanel(slug: string): PanelFile {
  const raw = JSON.parse(readFileSync(resolvePanelPath(slug), 'utf8')) as unknown
  const panel = PanelFileSchema.parse(raw)
  const harness = loadEventHarnessConfig()
  const target = harness.targetPanelSourceCount
  if (panel.sources.length !== target) {
    throw new Error(
      `[panel] ${resolvePanelPath(slug)} has ${panel.sources.length} sources; harness requires ${target}`,
    )
  }
  return panel
}

export interface FrozenMonitorFile {
  uuid?: string
  name?: string
  note?: string
  configSha256?: string
  monitoringObjective?: string
  prompt?: string
  query?: Record<string, unknown>
  dataSchema?: EventDefinition['monitor']['dataSchema']
}

export function loadFrozenMonitorFile(slug: string): FrozenMonitorFile {
  return JSON.parse(readFileSync(resolveMonitorPath(slug), 'utf8')) as FrozenMonitorFile
}
