/**
 * psychroStatePoints.test.ts — verification suite for psychroStatePoints.ts (v2.2)
 *
 * Expected values: psychrolib 2.5.0 (ASHRAE HOF IP formulations, 14.696 psia).
 * Scenario: monsoon OA 92°F/75%, room 70°F/50%, ADP 44°F, BF 0.06, 3000 CFM supply, sea level.
 *
 * File location: client/src/features/results/psychroStatePoints.test.ts
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import {
  calculatePsychroStatePoints,
  calculateAllSeasonStatePoints,
  type Season,
} from './psychroStatePoints';

beforeAll(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => vi.restoreAllMocks());

const CLIMATE = { outside: { monsoon: { db: 92, rh: 75 } } };
const run = (oaCfm: number, season: Season = 'monsoon') =>
  calculatePsychroStatePoints(CLIMATE, season, 70, 50, 44, 0.06, oaCfm, 3000, 0);

describe('state points match psychrolib (30% outdoor air, monsoon)', () => {
  const r = run(900);
  // [db °F, gr/lb, wb °F, enthalpy BTU/lb, rh %]
  const EXPECT = {
    amb: [92.0, 171.815, 84.923, 49.1249, 75.0],
    ra: [70.0, 54.483, 58.448, 25.3, 50.0],
    ma: [76.6, 89.683, 68.159, 32.4131, 65.392],
    cl: [44.0, 42.487, 44.0, 17.1183, 100.0],
    sa: [45.956, 45.318, 45.811, 18.0305, 98.949],
  } as const;

  it.each(Object.keys(EXPECT) as Array<keyof typeof EXPECT>)('%s', (name) => {
    const [db, gr, wb, h, rh] = EXPECT[name];
    const s = r[name];
    expect(s.db_num).toBeCloseTo(db, 2);
    expect(Math.abs(s.gr_num - gr)).toBeLessThan(0.05);
    expect(Math.abs(s.wb_num - wb)).toBeLessThan(0.1);
    expect(Math.abs(s.enth_num - h)).toBeLessThan(0.01);
    expect(Math.abs(s.rh_num - rh)).toBeLessThan(0.15);
  });
});

describe('coil SHR is the SHR of the COIL process, mixed air → supply air (FIX PSP-04)', () => {
  // [outdoor air CFM of 3000, percent outdoor air, coil SHR from psychrolib]
  const SHR_TABLE: Array<[number, number, number]> = [
    [0, 0, 0.7736],
    [300, 10, 0.6526],
    [900, 30, 0.5235],
    [3000, 100, 0.376],
  ];

  it.each(SHR_TABLE)('%d CFM outdoor air = %d percent → coil SHR %f', (oaCfm, _pct, shr) => {
    expect(parseFloat(run(oaCfm).sensibleHeatRatio)).toBeCloseTo(shr, 2);
  });

  it('is NOT the room-line SHR (RA → SA) once there is outdoor air; the two agree at 0%', () => {
    for (const oaCfm of [0, 300, 900, 3000]) {
      const r = run(oaCfm);
      const cp = 0.24 + 0.444 * (r.ra.gr_num / 7000);
      const roomLine = (cp * (r.ra.db_num - r.sa.db_num)) / (r.ra.enth_num - r.sa.enth_num);
      const coil = parseFloat(r.sensibleHeatRatio);
      if (oaCfm === 0) expect(coil).toBeCloseTo(roomLine, 3);
      else expect(roomLine - coil).toBeGreaterThan(0.1);
    }
  });

  it('falls as outdoor air rises (more latent load on the coil)', () => {
    const v = [0, 300, 900, 3000].map((cfm) => parseFloat(run(cfm).sensibleHeatRatio));
    expect(v[0]).toBeGreaterThan(v[1]);
    expect(v[1]).toBeGreaterThan(v[2]);
    expect(v[2]).toBeGreaterThan(v[3]);
  });

  it('contact factor is 1 − BF in cooling mode', () => {
    expect(run(900).contactFactor).toBe('0.940');
  });
});

describe('winter (heating) mode', () => {
  it('CL = SA = RA, SHR 1.000, contact factor 1.000', () => {
    const w = run(900, 'winter');
    expect(w.cl).toEqual(w.ra);
    expect(w.sa).toEqual(w.ra);
    expect(w.sensibleHeatRatio).toBe('1.000');
    expect(w.contactFactor).toBe('1.000');
  });
});

describe('calculateAllSeasonStatePoints', () => {
  const CLIMATE_ALL = {
    outside: {
      summer: { db: 104, rh: 30 },
      monsoon: { db: 92, rh: 75 },
      winter: { db: 41, rh: 55 },
    },
  };
  const all = (design?: Season) =>
    calculateAllSeasonStatePoints(CLIMATE_ALL, 70, 50, 44, 0.06, 900, 3000, 0, design);

  it('emits 71 fields: 23 state-point strings per season plus coil_shr and coil_contactFactor', () => {
    const f = all('monsoon');
    expect(Object.keys(f)).toHaveLength(71);
    expect(typeof f.sa_db_summer).toBe('string');
  });

  it('coil_shr and coil_contactFactor are NUMBERS (P1-PSP-01)', () => {
    const f = all('monsoon');
    expect(typeof f.coil_shr).toBe('number');
    expect(typeof f.coil_contactFactor).toBe('number');
    expect(f.coil_contactFactor).toBeCloseTo(0.94, 3);
  });

  it('coil_shr comes from the design season (default summer)', () => {
    const monsoon = calculatePsychroStatePoints(CLIMATE_ALL, 'monsoon', 70, 50, 44, 0.06, 900, 3000, 0);
    const summer = calculatePsychroStatePoints(CLIMATE_ALL, 'summer', 70, 50, 44, 0.06, 900, 3000, 0);
    expect(all('monsoon').coil_shr).toBeCloseTo(parseFloat(monsoon.sensibleHeatRatio), 9);
    expect(all().coil_shr).toBeCloseTo(parseFloat(summer.sensibleHeatRatio), 9);
    expect(all('monsoon').coil_shr).not.toBeCloseTo(all('summer').coil_shr as number, 2);
  });

  it('a winter design season gives coil_shr 1', () => {
    expect(all('winter').coil_shr).toBe(1);
  });
});

describe('KNOWN HAZARDS — current behaviour, pinned (see review)', () => {
  it('missing climate data silently falls back to built-in outdoor conditions', () => {
    const w = calculatePsychroStatePoints(undefined, 'winter', 70, 50, 44, 0.06, 0, 3000, 0);
    expect(w.amb.db_num).toBe(45); // a cold site would design against 45°F / 30%RH here
    expect(w.amb.rh_num).toBeCloseTo(30, 1);
    const s = calculatePsychroStatePoints({ outside: { summer: { db: '', rh: 'x' } } }, 'summer', 70, 50, 44, 0.06, 0, 3000, 0);
    expect(s.amb.db_num).toBe(95);
    expect(s.amb.rh_num).toBeCloseTo(40, 1);
  });

  it('mixing is by CFM fraction (volume), not mass: 50% OA is exactly the midpoint', () => {
    expect(run(1500).ma.db_num).toBeCloseTo(81, 9);
  });

  it('outdoor air above the supply flow is capped: MA = OA', () => {
    const r = run(99999);
    expect(r.ma.db_num).toBeCloseTo(r.amb.db_num, 9);
    expect(r.ma.gr_num).toBeCloseTo(r.amb.gr_num, 9);
  });
});