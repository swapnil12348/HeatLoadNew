/**
 * outdoorConditions.ts
 * One place that decides the outdoor design condition of a season, and what happens when it is missing.
 *
 * ── WHY (v1.0) ────────────────────────────────────────────────────────────────
 *
 *   Three modules each carried their own copy of the "climate data missing" defaults:
 *
 *     outdoorAirLoad.ts, psychroStatePoints.ts : summer 95°F/40%, monsoon 92°F/75%, winter 45°F/30%
 *     seasonalLoads.ts                         : 95°F dry-bulb for EVERY season, and a { db:95, rh:40 }
 *                                                fallback object that bypassed its own season-aware RH
 *                                                default (WARN-SL-02) whenever the season key was absent
 *
 *   With the winter climate missing, infiltration therefore saw a 95°F "winter" while the outdoor-air
 *   load used 45°F, so one room, one season, two different outdoors.
 *
 * ── BEHAVIOUR ─────────────────────────────────────────────────────────────────
 *
 *   A field is "defaulted" when it is absent, blank or not a number. Present fields are used as given
 *   (a numeric string is accepted). The flags let a caller warn or refuse. Whether missing climate data
 *   should be defaulted at all is a policy decision — this file is the single place to change it.
 */

import type { Season } from './rdsTypes';

export interface OutdoorClimate {
  outside?: Record<string, { db?: string | number; rh?: string | number }>;
}

export interface OutdoorCondition {
  db: number;
  rh: number;
  dbDefaulted: boolean;
  rhDefaulted: boolean;
}

/** Built-in design conditions used ONLY when the climate slice has no usable value. */
export const OUTDOOR_DEFAULTS: Readonly<Record<Season, { readonly db: number; readonly rh: number }>> = {
  summer:  { db: 95, rh: 40 },
  monsoon: { db: 92, rh: 75 },
  winter:  { db: 45, rh: 30 },
};

export const resolveOutdoorCondition = (
  climate: OutdoorClimate | null | undefined,
  season: Season
): OutdoorCondition => {
  const entry = climate?.outside?.[season];
  const dbParsed = parseFloat(String(entry?.db));
  const rhParsed = parseFloat(String(entry?.rh));
  const dbDefaulted = Number.isNaN(dbParsed);
  const rhDefaulted = Number.isNaN(rhParsed);
  const d = OUTDOOR_DEFAULTS[season];
  return {
    db: dbDefaulted ? d.db : dbParsed,
    rh: rhDefaulted ? d.rh : rhParsed,
    dbDefaulted,
    rhDefaulted,
  };
};