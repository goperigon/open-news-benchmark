import { z } from 'zod'

export const EventFieldRoleSchema = z.enum(['key', 'eventDate', 'attribute', 'summary'])
export const EventFieldKindSchema = z.enum(['org', 'label', 'text', 'date', 'number', 'boolean', 'url', 'array'])

export const EventFieldDefSchema = z.object({
  role: EventFieldRoleSchema,
  kind: EventFieldKindSchema.optional(),
  required: z.boolean().optional(),
  monitorField: z.string().optional(),
  participantField: z.string().optional(),
})

export const EventNounSchema = z.object({
  singular: z.string().min(1),
  plural: z.string().min(1),
})

export const EventPanelHintsSchema = z.object({
  seedDomains: z.array(z.string()).default([]),
  languages: z.array(z.string()).default(['en']),
  countries: z.array(z.string()).default(['US']),
})

export const EventMonitorDefSchema = z.object({
  monitoringObjective: z.string().min(1),
  prompt: z.string().min(1),
  query: z.record(z.unknown()),
  dataSchema: z.object({
    version: z.literal('V1'),
    allowExtra: z.boolean().optional(),
    schema: z.record(z.unknown()),
  }),
  classificationType: z.enum(['EVENT', 'MENTIONS', 'TOPIC']).default('EVENT'),
})

export const EventDefinitionSchema = z.object({
  schemaVersion: z.literal(1),
  slug: z.string().regex(/^[a-z0-9-]+$/),
  displayName: z.string().min(1),
  /** When set, Perigon monitor name is `Benchmark: ${benchmarkMonitorName}` instead of displayName. */
  benchmarkMonitorName: z.string().min(1).optional(),
  eventNoun: EventNounSchema,
  objective: z.string().min(1),
  include: z.array(z.string()).default([]),
  exclude: z.array(z.string()).default([]),
  monitor: EventMonitorDefSchema,
  fields: z.record(EventFieldDefSchema),
  headlineKeywords: z.array(z.string()).default([]),
  baselineQuery: z.string().min(1),
  panel: EventPanelHintsSchema.default({}),
})

export type EventDefinition = z.infer<typeof EventDefinitionSchema>
export type EventFieldDef = z.infer<typeof EventFieldDefSchema>
