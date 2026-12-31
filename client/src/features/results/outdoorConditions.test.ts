/**
 * outdoorConditions.test.ts — verification suite for outdoorConditions.ts
 *
 * File location: client/src/features/results/outdoorConditions.test.ts
 */
import { describe, it, expect } from 'vitest';
import { OUTDOOR_DEFAULTS, resolveOutdoorCondition } from './outdoorConditions';
import type { Season } from './rdsTypes';

describe('built-in defaults (used ONLY when the climate slice has no usable value)', () => {
  it('summer 95°F/40%, monsoon 92°F/75%, winter 45°F/30%', () => {
    expect(OUTDOOR_DEFAULTS).toEqual({
      summer: { db: 95, rh: 40 },
      monsoon: { db: 92, rh: 75 },
      winter: { db: 45, rh: 30 },
    });
  });
});

describe('resolveOutdoorCondition', () => {
  it('uses the climate values as given, numbers or numeric strings, and reports nothing defaulted', () => {
    const r = resolveOutdoorCondition({ outside: { winter: { db: '41.5', rh: 55 } } }, 'winter');
    expect(r).toEqual({ db: 41.5, rh: 55, dbDefaulted: false, rhDefaulted: false });
  });

  it('0 is a value, not a missing field (a 0%RH outdoor condition is not replaced by the default)', () => {
    const r = resolveOutdoorCondition({ outside: { summer: { db: 0, rh: 0 } } }, 'summer');
    expect(r).toEqual({ db: 0, rh: 0, dbDefaulted: false, rhDefaulted: false });
  });

  it.each([[undefined], [null], [''], ['abc'], [NaN]])('a %s field falls back to the season default and is flagged', (bad) => {
    const r = resolveOutdoorCondition({ outside: { monsoon: { db: bad as unknown as number, rh: 80 } } }, 'monsoon');
    expect(r.db).toBe(92);
    expect(r.dbDefaulted).toBe(true);
    expect(r.rh).toBe(80); // the other field is independent
    expect(r.rhDefaulted).toBe(false);
  });

  it.each(['summer', 'monsoon', 'winter'] as Season[])('%s: missing season key, missing outside, null and undefined climate all give both defaults', (season) => {
    const d = OUTDOOR_DEFAULTS[season];
    for (const climate of [undefined, null, {}, { outside: {} }]) {
      expect(resolveOutdoorCondition(climate, season)).toEqual({ db: d.db, rh: d.rh, dbDefaulted: true, rhDefaulted: true });
    }
  });

  it('winter defaults are the cold ones — not the 95°F that seasonalLoads.ts used before v2.4', () => {
    expect(resolveOutdoorCondition({}, 'winter').db).toBe(45);
  });
});