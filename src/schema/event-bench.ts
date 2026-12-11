import { z } from 'zod'

import { PanelFileSchema } from './panel.ts'

export const NormalizedEventSchema = z.object({
  shortDescription: z.string(),
  keys: z.record(z.array(z.string())),
  attributes: z.record(z.unknown()).default({}),
  citationUrls: z.array(z.string()),
  eventDate: z.string().optional(),
  articlePublishedAt: z.string().optional(),
  structured: z.boolean().optional(),
})

export type NormalizedEvent = z.infer<typeof NormalizedEventSchema>

export const EventPanelFileSchema = PanelFileSchema

/** @deprecated Use NormalizedEvent; kept for transitional imports. */
export const NormalizedCyberIncidentSchema = z.object({
  discoveryDate: z.string().optional(),
  shortDescription: z.string(),
  attackType: z.string().optional(),
  impactedOrganizationNames: z.array(z.string()),
  impactedOrganizationDomains: z.array(z.string()).optional(),
  organizationRoles: z.array(z.string()).optional(),
  peopleAffectedCount: z.number().int().nullable().optional(),
  dataTypesCompromised: z.array(z.string()).optional(),
  countriesAffected: z.array(z.string()).optional(),
  citationUrls: z.array(z.string()),
  articlePublishedAt: z.string().optional(),
  structured: z.boolean().optional(),
})

export type NormalizedCyberIncident = z.infer<typeof NormalizedCyberIncidentSchema>

export function normalizedEventToLegacy(incident: NormalizedEvent): NormalizedCyberIncident {
  const keyOrgs =
    incident.keys.organization ?? incident.keys.companyName ?? incident.keys.impactedOrganizationNames ?? []
  const displayOrgs = Array.isArray(incident.attributes.impactedOrganizationNames)
    ? (incident.attributes.impactedOrganizationNames as string[])
    : Array.isArray(incident.attributes.companyName)
      ? (incident.attributes.companyName as string[])
      : keyOrgs
  return {
    shortDescription: incident.shortDescription,
    attackType: typeof incident.attributes.attackType === 'string' ? incident.attributes.attackType : undefined,
    impactedOrganizationNames: displayOrgs,
    impactedOrganizationDomains: Array.isArray(incident.attributes.impactedOrganizationDomains)
      ? (incident.attributes.impactedOrganizationDomains as string[])
      : undefined,
    citationUrls: incident.citationUrls,
    discoveryDate: incident.eventDate,
    articlePublishedAt: incident.articlePublishedAt,
    structured: incident.structured,
    dataTypesCompromised: Array.isArray(incident.attributes.dataTypesCompromised)
      ? (incident.attributes.dataTypesCompromised as string[])
      : undefined,
    countriesAffected: Array.isArray(incident.attributes.countriesAffected)
      ? (incident.attributes.countriesAffected as string[])
      : undefined,
  }
}

export function legacyToNormalizedEvent(
  incident: NormalizedCyberIncident,
  keyField = 'impactedOrganizationNames'
): NormalizedEvent {
  return {
    shortDescription: incident.shortDescription,
    keys: { [keyField]: incident.impactedOrganizationNames },
    attributes: {
      attackType: incident.attackType,
      impactedOrganizationDomains: incident.impactedOrganizationDomains,
      dataTypesCompromised: incident.dataTypesCompromised,
      countriesAffected: incident.countriesAffected,
    },
    citationUrls: incident.citationUrls,
    eventDate: incident.discoveryDate,
    articlePublishedAt: incident.articlePublishedAt,
    structured: incident.structured,
  }
}
