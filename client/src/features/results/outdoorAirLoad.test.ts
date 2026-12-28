/**
 * outdoorAirLoad.test.ts — verification suite for outdoorAirLoad.ts (unchanged source)
 *
 * Expected values: psychrolib 2.5.0 (ASHRAE HOF IP formulations) with the file's own method:
 *   oaSensible = 1.08 × CFM × Δt,  oaLatent = 0.68 × CFM × Δgr,  oaTotal = 4.5 × CFM × Δh
 * (altitude: both factors × (1 − 6.8754e-6 × ft)^5.2559).
 * Scenario: room 75°F/50%, 1000 CFM outdoor air.
 *
 * File location: client/src/features/results/outdoorAirLoad.test.ts
 */
import { describe, it, expect } from 'vitest';
import { calculateOutdoorAirLoad, calculateAllSeasonOALoads, type Season } from './outdoorAirLoad';

const CLIMATE = {
  outside: {
    summer: { db: 104, rh: 30 },
    monsoon: { db: 92, rh: 75 },
    winter: { db: 41, rh: 55 },
  },
};
const relErr = (a: number, b: number): number => Math.abs(a / b - 1);
const run = (season: Season, elev: number | string = 0) =>
  calculateOutdoorAirLoad(1000, CLIMATE, season, 75, 50, elev);

describe('loads match the file\'s method evaluated with psychrolib', () => {
  // [season, oaSensible, oaLatentSigned, oaTotal]
  const REF: Array<[Season, number, number, number]> = [
    ['summer', 31320, 22202.1, 55094.1],
    ['monsoon', 18360, 72872.6, 94582.4],
    ['winter', -36720, -29874.6, -67827.1],
  ];

  it.each(REF)('%s', (season, sens, latSigned, total) => {
    const r = run(season);
    expect(r.oaSensible).toBe(sens); // Cs = 1.08 exactly at sea level
    expect(relErr(r.oaLatentSigned, latSigned)).toBeLessThan(1e-3);
    expect(r.oaLatent).toBe(Math.max(0, r.oaLatentSigned));
    expect(relErr(r.oaTotal, total)).toBeLessThan(1e-3);
    expect(r.cfmOA).toBe(1000);
  });

  it('sign convention: positive = load on the coil; cold winter air is a negative sensible and total load', () => {
    const w = run('winter');
    expect(w.oaSensible).toBeLessThan(0);
    expect(w.oaTotal).toBeLessThan(0);
  });

  it('oaTotal (enthalpy) runs a few percent above the linear sensible + latent split — by design, documented in the file', () => {
    const m = run('monsoon');
    const split = m.oaSensible + m.oaLatentSigned;
    expect(m.oaTotal).toBeGreaterThan(split);
    expect(relErr(m.oaTotal, split)).toBeLessThan(0.05); // 3.5% here: 1.08 / 0.68 vs the exact 0.24+0.444W / (1061+0.444t)
  });

  it('altitude: both factors and the enthalpy load scale with the site pressure (5280 ft)', () => {
    const r = run('monsoon', 5280);
    expect(r.oaSensible).toBe(15117); // 1.08 × 0.82337 × 1000 × 17
    expect(relErr(r.oaTotal, 92233.2)).toBeLessThan(2e-3);
    expect(relErr(r.oaLatentSigned, 73729.7)).toBeLessThan(2e-3);
  });

  it('accepts numeric strings for room conditions and elevation', () => {
    const a = calculateOutdoorAirLoad(1000, CLIMATE, 'monsoon', '75', '50', '5280');
    const b = run('monsoon', 5280);
    expect(a).toEqual(b);
  });

  it('calculateAllSeasonOALoads returns all three seasons, identical to the single-season calls', () => {
    const all = calculateAllSeasonOALoads(1000, CLIMATE, 75, 50, 0);
    expect(Object.keys(all).sort()).toEqual(['monsoon', 'summer', 'winter']);
    for (const s of ['summer', 'monsoon', 'winter'] as const) expect(all[s]).toEqual(run(s));
  });
});

describe('latent load is floored at 0 for dry outdoor air', () => {
  const dry = calculateOutdoorAirLoad(1000, { outside: { summer: { db: 100, rh: 9.9 } } }, 'summer', 75, 50, 0);

  it('oaLatent is 0 while oaLatentSigned keeps the drying benefit', () => {
    expect(dry.oaLatent).toBe(0);
    expect(relErr(-dry.oaLatentSigned, 24887.4)).toBeLessThan(1e-3);
  });

  it('oaTotal still credits the drying (≈ 1,450 BTU/hr, not the 27,000 of the sensible load)', () => {
    expect(dry.oaSensible).toBe(27000);
    expect(Math.abs(dry.oaTotal - 1453.4)).toBeLessThan(30);
  });
});

describe('KNOWN HAZARDS — current behaviour, pinned (see review)', () => {
  it('a missing / NaN / negative outdoor-air CFM is a ZERO load, with no warning', () => {
    for (const bad of [undefined, null, NaN, 0, -5]) {
      const r = calculateOutdoorAirLoad(bad as unknown as number, CLIMATE, 'monsoon', 75, 50, 0);
      expect(r.oaSensible).toBe(0);
      expect(r.oaLatent).toBe(0);
      expect(r.oaTotal).toBe(0);
      expect(r.methodNote).toBe('');
    }
  });

  it('missing climate data silently falls back to built-in outdoor conditions (same table as psychroStatePoints.ts)', () => {
    expect(calculateOutdoorAirLoad(1000, undefined, 'summer', 75, 50, 0).dbOut).toBe(95);
    expect(calculateOutdoorAirLoad(1000, undefined, 'monsoon', 75, 50, 0).dbOut).toBe(92);
    expect(calculateOutdoorAirLoad(1000, undefined, 'winter', 75, 50, 0).dbOut).toBe(45);
    // a blank field falls back independently of the other one
    const mixed = calculateOutdoorAirLoad(1000, { outside: { winter: { db: '', rh: 80 } } }, 'winter', 75, 50, 0);
    expect(mixed.dbOut).toBe(45);
  });
});