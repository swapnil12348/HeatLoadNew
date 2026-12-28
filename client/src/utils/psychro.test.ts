/**
 * psychro.test.ts — verification suite for psychro.ts (v2.4)
 *
 * WHERE THE EXPECTED VALUES COME FROM (none are copied from psychro.ts output)
 *   • REF_STATES   psychrolib 2.5.0 — ASHRAE HOF IP formulations, standard-atmosphere
 *                  pressure. Cross-checked with CoolProp 8.1.0 humid air (IAPWS-95,
 *                  real gas): humidity ratio within 0.55% (the enhancement factor
 *                  ASHRAE's simplified form omits), dew point within 0.07°F.
 *   • ADP_CASES    brute-force scan of the room → saturation line on psychrolib's
 *                  saturation curve (a different algorithm from the solver in psychro.ts).
 *   • Hand calculations where a comment says so.
 *
 * File location: client/src/utils/psychro.test.ts  (vitest.config.ts picks up *.test.ts)
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import ASHRAE from '../constants/ashrae';
import {
  altitudeCorrectionFactor,
  sitePressure,
  sensibleFactor,
  latentFactor,
  calculateGrains,
  calculateRH,
  calculateDewPoint,
  grainsFromDewPoint,
  calculateEnthalpy,
  calculateWetBulb,
  calculateSpecificVolume,
  calculateAdpFromLoads,
  calculateAdpFromLoadsDetailed,
  calculateRequiredADP,
} from './psychro';

// Invalid-input paths warn on purpose; keep the test output readable but still assertable.
const makeWarnSpy = () => vi.spyOn(console, 'warn').mockImplementation(() => {});
let warnSpy: ReturnType<typeof makeWarnSpy>;
beforeAll(() => {
  warnSpy = makeWarnSpy();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
beforeEach(() => warnSpy.mockClear());
afterAll(() => vi.restoreAllMocks());

const relErr = (actual: number, expected: number): number => Math.abs(actual / expected - 1);

// ─────────────────────────────────────────────────────────────────────────────
// 0. The reference values below assume these constants. If constants/ashrae.ts
//    is edited on purpose, update the references on purpose too.
// ─────────────────────────────────────────────────────────────────────────────
describe('constants assumed by this suite', () => {
  it('ASHRAE constants have the values the references were derived with', () => {
    expect(ASHRAE.SENSIBLE_FACTOR_SEA_LEVEL).toBe(1.08);
    expect(ASHRAE.LATENT_FACTOR_SEA_LEVEL).toBe(0.68);
    expect(ASHRAE.GR_PER_LB).toBe(7000);
    expect(ASHRAE.LATENT_HFG_BTU_LB).toBe(1061);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. Agreement with an independent implementation
// ─────────────────────────────────────────────────────────────────────────────
type RefState = readonly [
  db: number, rh: number, elev: number,
  gr: number, dp: number, wb: number, h: number, v: number,
];

// [dbF, rh %, elevFt, grains gr/lb, dew/frost point °F, wet bulb °F, enthalpy BTU/lb, volume ft³/lb]
const REF_STATES: readonly RefState[] = [
  [70, 50, 0, 54.4829, 50.528, 58.448, 25.3000, 13.5201],
  [75, 50, 0, 64.6497, 55.120, 62.552, 28.1066, 13.6792],
  [68, 45, 0, 45.6954, 45.894, 55.536, 23.4432, 13.4422],
  [72, 30, 0, 34.8322, 38.908, 54.390, 22.7186, 13.5106],
  [95, 40, 0, 98.9212, 66.892, 75.076, 38.3897, 14.3010],
  [80, 60, 0, 92.0881, 64.876, 69.646, 33.6252, 13.8929],
  [70, 10, 0, 10.7886, 13.252, 46.834, 18.4831, 13.3861],
  [68, 20, 0, 20.1913, 26.224, 48.677, 19.4675, 13.3643],
  [70, 5, 0, 5.3876, -0.352, 45.189, 17.6405, 13.3695],
  [72, 2, 0, 2.3049, -15.969, 45.199, 17.6399, 13.4105],
  [70, 1, 0, 1.0765, -29.101, 43.837, 16.9679, 13.3563],
  [95, 20, 5280, 59.5396, 47.672, 64.124, 32.1833, 17.2152],
  [70, 50, 5280, 66.3487, 50.528, 57.603, 27.1512, 16.4646],
  [75, 45, 1000, 60.2735, 52.243, 60.930, 27.4225, 14.1703],
  [35, 80, 0, 23.8237, 29.763, 32.797, 12.0639, 12.5389],
  [35, 1, 0, 0.2962, -49.674, 22.774, 8.4456, 12.4715],
  [14, 70, 0, 7.8311, 6.878, 12.241, 4.5539, 11.9627],
  [14, 20, 0, 2.2346, -16.519, 9.223, 3.7007, 11.9473],
];

describe('agrees with psychrolib (ASHRAE HOF formulations)', () => {
  it.each(REF_STATES)('%d°F, RH %d, %d ft', (db, rh, elev, gr, dp, wb, h, v) => {
    const g = calculateGrains(db, rh, elev);
    expect(relErr(g, gr)).toBeLessThan(2e-4);

    const dpCode = calculateDewPoint(db, rh);
    expect(dpCode).not.toBeNull();
    expect(Math.abs((dpCode as number) - dp)).toBeLessThan(0.06); // code rounds to 0.1°F

    expect(Math.abs(calculateWetBulb(db, rh, elev) - wb)).toBeLessThan(0.1);
    expect(Math.abs(calculateEnthalpy(db, g) - h)).toBeLessThan(0.002);
    expect(Math.abs(calculateSpecificVolume(db, g, elev) - v)).toBeLessThan(0.001);
    expect(Math.abs(calculateRH(db, g, elev) - rh)).toBeLessThan(1e-6);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Dew point vs frost point at the dry end (FIX-DOC-01)
// ─────────────────────────────────────────────────────────────────────────────
describe('below 0°C the code reports the FROST point (saturation over ice)', () => {
  it('1%RH @ 70°F is −29.1°F — not the −35.1°F the pre-2.4 header and sanity table claimed', () => {
    expect(calculateDewPoint(70, 1)).toBeCloseTo(-29.1, 1);
  });

  it('a −40°F (= −40°C) frost point at 70°F is 0.513%RH (rule of thumb: ~0.5%)', () => {
    expect(calculateRH(70, grainsFromDewPoint(-40))).toBeCloseTo(0.5128, 2);
  });

  it('dew/frost point ↔ humidity ratio round-trips within the 0.1°F rounding', () => {
    const cases: Array<[number, number]> = [[70, 1], [72, 2], [72, 5], [68, 20], [70, 50], [75, 50]];
    for (const [db, rh] of cases) {
      const dp = calculateDewPoint(db, rh) as number;
      expect(relErr(grainsFromDewPoint(dp), calculateGrains(db, rh))).toBeLessThan(0.006);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Physical invariants over a grid
// ─────────────────────────────────────────────────────────────────────────────
describe('physical invariants', () => {
  const dbs = [14, 35, 55, 70, 95, 110];
  const rhs = [1, 5, 10, 30, 50, 70, 90];

  it('dew/frost point ≤ wet bulb ≤ dry bulb (0.1°F rounding allowed)', () => {
    for (const db of dbs) {
      for (const rh of rhs) {
        const dp = calculateDewPoint(db, rh) as number;
        const wb = calculateWetBulb(db, rh);
        expect(dp, `dp @ ${db}F/${rh}%`).toBeLessThanOrEqual(wb + 0.1);
        expect(wb, `wb @ ${db}F/${rh}%`).toBeLessThanOrEqual(db + 0.1);
      }
    }
  });

  it('humidity ratio rises with RH and with dry bulb', () => {
    for (const db of dbs) {
      let prev = -1;
      for (const rh of rhs) {
        const g = calculateGrains(db, rh);
        expect(g).toBeGreaterThan(prev);
        prev = g;
      }
    }
    for (const rh of rhs) {
      let prev = -1;
      for (const db of dbs) {
        const g = calculateGrains(db, rh);
        expect(g).toBeGreaterThan(prev);
        prev = g;
      }
    }
  });

  it('RH → grains → RH round-trips', () => {
    for (const db of dbs) {
      for (const rh of rhs) {
        expect(calculateRH(db, calculateGrains(db, rh))).toBeCloseTo(rh, 6);
      }
    }
  });

  it('at 100%RH dew point = wet bulb = dry bulb', () => {
    for (const db of dbs) {
      expect(calculateDewPoint(db, 100)).toBeCloseTo(db, 1);
      expect(calculateWetBulb(db, 100)).toBeCloseTo(db, 1);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Altitude
// ─────────────────────────────────────────────────────────────────────────────
describe('altitude correction', () => {
  it('sea level is exactly 1 / 1013.25 hPa', () => {
    expect(altitudeCorrectionFactor(0)).toBe(1);
    expect(sitePressure(0)).toBeCloseTo(1013.25, 6);
  });

  it('Denver (5280 ft): Cf = 0.8234, 834.3 hPa, sensible 0.8892, latent 0.5599', () => {
    // hand calc: (1 − 6.8754e-6 × 5280)^5.2559 = 0.82337
    expect(altitudeCorrectionFactor(5280)).toBeCloseTo(0.82337, 4);
    expect(sitePressure(5280)).toBeCloseTo(834.28, 1);
    expect(sensibleFactor(5280)).toBeCloseTo(0.88924, 3);
    expect(latentFactor(5280)).toBeCloseTo(0.55989, 3);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. calculateAdpFromLoads
// ─────────────────────────────────────────────────────────────────────────────
describe('calculateAdpFromLoads', () => {
  it('hand calc: 75°F, 60,000 BTU/hr, 3000 CFM, BF 0.10 → 54.4°F', () => {
    // coilAir = 3000 × 0.9 = 2700; ΔT = 60000 / (1.08 × 2700) = 20.576; ADP = 54.424
    expect(calculateAdpFromLoads(75, 60000, 3000, 0.1)).toBe(54.4);
  });

  it('at 5280 ft the same load needs a colder ADP (lower air density): 50.0°F', () => {
    expect(calculateAdpFromLoads(75, 60000, 3000, 0.1, 5280)).toBe(50.0);
  });

  it('clamps to [35°F, dbIn − 2°F] (documented behaviour — callers are NOT told)', () => {
    expect(calculateAdpFromLoads(75, 200000, 3000, 0.1)).toBe(35); // raw 6.4°F
    expect(calculateAdpFromLoads(75, 100, 3000, 0.1)).toBe(73); // raw 74.97°F
  });

  it('returns ASHRAE.DEFAULT_ADP for zero load, zero airflow or NaN (documented behaviour)', () => {
    expect(calculateAdpFromLoads(75, 0, 3000, 0.1)).toBe(ASHRAE.DEFAULT_ADP);
    expect(calculateAdpFromLoads(75, 60000, 0, 0.1)).toBe(ASHRAE.DEFAULT_ADP);
    expect(calculateAdpFromLoads(75, NaN, 3000, 0.1)).toBe(ASHRAE.DEFAULT_ADP);
  });
});

describe('calculateAdpFromLoadsDetailed (v2.5)', () => {
  it('returns exactly the value calculateAdpFromLoads returns, over a grid incl. invalid and clamped cases', () => {
    for (const db of [70, 75]) {
      for (const ersh of [-1, 0, 100, 20000, 60000, 200000, NaN]) {
        for (const cfm of [0, 500, 3000]) {
          for (const bf of [0, 0.1, 0.5, NaN]) {
            for (const elev of [0, 5280]) {
              expect(calculateAdpFromLoadsDetailed(db, ersh, cfm, bf, elev).adp).toBe(
                calculateAdpFromLoads(db, ersh, cfm, bf, elev)
              );
            }
          }
        }
      }
    }
  });

  it("'ok': calculated, unclamped, no note", () => {
    const r = calculateAdpFromLoadsDetailed(75, 60000, 3000, 0.1);
    expect(r.status).toBe('ok');
    expect(r.adp).toBe(54.4);
    expect(r.rawADP).toBeCloseTo(54.424, 2);
    expect(r.note).toBe('');
  });

  it("'clamped_low': the load needs a colder coil than chilled water can give", () => {
    const r = calculateAdpFromLoadsDetailed(75, 200000, 3000, 0.1);
    expect(r.status).toBe('clamped_low');
    expect(r.adp).toBe(35);
    expect(r.rawADP).toBeCloseTo(6.41, 1);
    expect(r.note).toMatch(/below the 35°F minimum coil temperature/);
  });

  it("'clamped_high': near-zero load", () => {
    const r = calculateAdpFromLoadsDetailed(75, 100, 3000, 0.1);
    expect(r.status).toBe('clamped_high');
    expect(r.adp).toBe(73);
    expect(r.rawADP).toBeCloseTo(74.97, 1);
  });

  it("'default_invalid_input' and 'default_no_load' say the default is NOT derived from the loads", () => {
    const bad = calculateAdpFromLoadsDetailed(75, NaN, 3000, 0.1);
    expect(bad.status).toBe('default_invalid_input');
    expect(bad.adp).toBe(ASHRAE.DEFAULT_ADP);
    expect(bad.rawADP).toBeNull();
    expect(bad.note).toMatch(/NOT derived from this room's loads/);

    for (const [ersh, cfm] of [[0, 3000], [60000, 0], [-5, 3000]] as Array<[number, number]>) {
      const r = calculateAdpFromLoadsDetailed(75, ersh, cfm, 0.1);
      expect(r.status).toBe('default_no_load');
      expect(r.adp).toBe(ASHRAE.DEFAULT_ADP);
    }
  });

  it('is EXACT for effective sensible heat (Carrier dehumidified-air relation); plain room heat reads 0.4°F warm', () => {
    // room 75°F, OA 95°F, 600 of 3000 CFM outdoor air, BF 0.10, true ADP 50°F (derivation in the v2.5 changelog)
    const cs = ASHRAE.SENSIBLE_FACTOR_SEA_LEVEL;
    const cfm = 3000, oaCfm = 600, bf = 0.1, adp = 50;
    const tMixed = 75 + (oaCfm / cfm) * (95 - 75); // 79°F entering the coil
    const tLeave = adp + bf * (tMixed - adp); // 52.9°F leaving the coil
    const rsh = cs * cfm * (75 - tLeave); // room sensible heat that air removes
    const ersh = rsh + bf * (cs * oaCfm * (95 - 75)); // + BF × OA sensible = effective room sensible heat
    expect(calculateAdpFromLoads(75, ersh, cfm, bf)).toBe(50);
    expect(calculateAdpFromLoads(75, rsh, cfm, bf)).toBeCloseTo(50.4, 1);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. calculateRequiredADP — the ESHF-line classification (FIX-ADP-01 / 02)
// ─────────────────────────────────────────────────────────────────────────────
const Cs = ASHRAE.SENSIBLE_FACTOR_SEA_LEVEL;
const Cl = ASHRAE.LATENT_FACTOR_SEA_LEVEL;
/** Sensible fraction of the line room → saturation(adp). 100%RH on calculateGrains is the saturation curve. */
const sensibleFraction = (db: number, gr: number, adp: number, elev = 0): number => {
  const s = Cs * (db - adp);
  const l = Cl * (gr - calculateGrains(adp, 100, elev));
  return s / (s + l);
};
const run = (db: number, rh: number, eshf: number, elev = 0) =>
  calculateRequiredADP(db, calculateGrains(db, rh, elev), 100000 * eshf, 100000 * (1 - eshf), elev);

interface AdpCase {
  db: number;
  rh: number;
  eshf: number;
  type: 'found' | 'no_solution';
  /** found: required ADP (°F) */
  adp?: number;
  /** no_solution: required ADP below freezing (°F) when one exists, otherwise the line never meets saturation */
  belowFreezing?: number;
}

// Brute-force reference, psychrolib saturation curve, Cs = 1.08, Cl = 0.68, sea level.
const ADP_CASES: AdpCase[] = [
  // comfort room 75°F / 50%RH  (S falls to a minimum of ≈ 0.635 near 25°F)
  { db: 75, rh: 50, eshf: 0.99, type: 'found', adp: 55.0 }, // old code: no_solution (false alarm)
  { db: 75, rh: 50, eshf: 0.97, type: 'found', adp: 54.7 }, // old code: no_solution (false alarm)
  { db: 75, rh: 50, eshf: 0.95, type: 'found', adp: 54.4 },
  { db: 75, rh: 50, eshf: 0.9, type: 'found', adp: 53.5 },
  { db: 75, rh: 50, eshf: 0.85, type: 'found', adp: 52.3 },
  { db: 75, rh: 50, eshf: 0.8, type: 'found', adp: 50.8 },
  { db: 75, rh: 50, eshf: 0.75, type: 'found', adp: 48.6 },
  { db: 75, rh: 50, eshf: 0.7, type: 'found', adp: 45.1 },
  { db: 75, rh: 50, eshf: 0.65, type: 'found', adp: 36.6 },
  { db: 75, rh: 50, eshf: 0.6, type: 'no_solution' }, // old code: sensible_only (FALSE ALL-CLEAR)
  { db: 75, rh: 50, eshf: 0.4, type: 'no_solution' }, // old code: sensible_only (FALSE ALL-CLEAR)
  // pharma room 68°F / 45%RH
  { db: 68, rh: 45, eshf: 0.99, type: 'found', adp: 45.7 },
  { db: 68, rh: 45, eshf: 0.95, type: 'found', adp: 44.8 },
  { db: 68, rh: 45, eshf: 0.9, type: 'found', adp: 43.3 },
  { db: 68, rh: 45, eshf: 0.8, type: 'found', adp: 38.2 },
  { db: 68, rh: 45, eshf: 0.75, type: 'found', adp: 32.4 },
  { db: 68, rh: 45, eshf: 0.7, type: 'no_solution' }, // old code: sensible_only
  { db: 68, rh: 45, eshf: 0.5, type: 'no_solution' }, // old code: sensible_only
  // drier room 68°F / 30%RH (dew point ≈ 31°F)
  { db: 68, rh: 30, eshf: 0.99, type: 'found', adp: 35.0 },
  { db: 68, rh: 30, eshf: 0.97, type: 'found', adp: 34.0 },
  { db: 68, rh: 30, eshf: 0.95, type: 'found', adp: 32.9 },
  { db: 68, rh: 30, eshf: 0.9, type: 'no_solution', belowFreezing: 29.5 }, // old: sensible_only
  { db: 68, rh: 30, eshf: 0.85, type: 'no_solution', belowFreezing: 23.7 }, // old: sensible_only
  { db: 68, rh: 30, eshf: 0.8, type: 'no_solution' },
  { db: 68, rh: 30, eshf: 0.5, type: 'no_solution' },
  // dry room 70°F / 20%RH (dew point ≈ 26°F): every ADP is below freezing
  { db: 70, rh: 20, eshf: 0.99, type: 'no_solution', belowFreezing: 27.0 }, // old: sensible_only
  { db: 70, rh: 20, eshf: 0.9, type: 'no_solution', belowFreezing: 15.4 }, // old: sensible_only
  { db: 70, rh: 20, eshf: 0.85, type: 'no_solution' },
  { db: 70, rh: 20, eshf: 0.5, type: 'no_solution' },
];

describe('calculateRequiredADP — matches a brute-force reference', () => {
  it.each(ADP_CASES)('room $db°F / $rh RH, ESHF $eshf → $type', (c) => {
    const res = run(c.db, c.rh, c.eshf);
    expect(res.type).toBe(c.type);

    if (c.type === 'found') {
      expect(res.requiredADP).not.toBeNull();
      expect(Math.abs((res.requiredADP as number) - (c.adp as number))).toBeLessThan(0.25);
      expect(res.requiredADP as number).toBeGreaterThanOrEqual(32);
    } else {
      expect(res.requiredADP).toBeNull();
      if (c.belowFreezing !== undefined) {
        expect(res.note).toMatch(/below freezing/i);
        const m = /about (-?\d+\.\d)°F/.exec(res.note);
        expect(m, `note should state the ADP: "${res.note}"`).not.toBeNull();
        expect(Math.abs(Number((m as RegExpExecArray)[1]) - c.belowFreezing)).toBeLessThan(0.4);
      } else {
        expect(res.note).toMatch(/does not meet the saturation curve/i);
      }
    }
  });
});

describe('calculateRequiredADP — properties', () => {
  const rooms: Array<[number, number]> = [[75, 50], [68, 45], [68, 30], [70, 20], [72, 40], [70, 10]];
  const eshfs = [0.4, 0.5, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 0.97, 0.99];

  it('NEVER reports "sensible_only" for ESHF < 0.995 (the pre-2.4 false all-clear)', () => {
    for (const [db, rh] of rooms) {
      for (const e of eshfs) {
        expect(run(db, rh, e).type, `${db}F/${rh}% ESHF ${e}`).not.toBe('sensible_only');
      }
    }
  });

  it('every room with a dew point ≤ 32°F and any real latent load is "no_solution"', () => {
    for (const [db, rh] of [[70, 20], [70, 10], [68, 15], [72, 5]] as Array<[number, number]>) {
      expect((calculateDewPoint(db, rh) as number) <= 32).toBe(true);
      for (const e of [0.5, 0.8, 0.95, 0.99]) {
        expect(run(db, rh, e).type, `${db}F/${rh}% ESHF ${e}`).toBe('no_solution');
      }
    }
  });

  it('a "found" ADP actually satisfies S(adp) = ESHF and is the WARMEST such ADP', () => {
    for (const [db, rh] of rooms) {
      const gr = calculateGrains(db, rh);
      const dp = calculateDewPoint(db, rh) as number;
      for (const e of eshfs) {
        const res = run(db, rh, e);
        if (res.type !== 'found') continue;
        const adp = res.requiredADP as number;
        expect(Math.abs(sensibleFraction(db, gr, adp) - e), `${db}F/${rh}% ESHF ${e}`).toBeLessThan(0.004);
        for (let t = adp + 0.3; t < dp - 0.05; t += 0.5) {
          expect(sensibleFraction(db, gr, t) - e, `warmer ADP ${t} @ ${db}F/${rh}% ESHF ${e}`).toBeGreaterThan(-0.002);
        }
      }
    }
  });

  it('a more latent-heavy room never needs a warmer coil (ADP is non-decreasing in ESHF)', () => {
    for (const [db, rh] of rooms) {
      let prev = -Infinity;
      for (let e = 0.5; e <= 0.99; e += 0.01) {
        const res = run(db, rh, e);
        if (res.type !== 'found') continue;
        expect(res.requiredADP as number).toBeGreaterThanOrEqual(prev - 0.11); // 0.1°F rounding
        prev = res.requiredADP as number;
      }
    }
  });

  it('works at altitude: Denver 75°F/50%RH, ESHF 0.8 is found and satisfies S(adp) = ESHF', () => {
    const gr = calculateGrains(75, 50, 5280);
    const res = run(75, 50, 0.8, 5280);
    expect(res.type).toBe('found');
    expect(Math.abs(sensibleFraction(75, gr, res.requiredADP as number, 5280) - 0.8)).toBeLessThan(0.004);
  });
});

describe('calculateRequiredADP — non-ADP outcomes', () => {
  const gr = calculateGrains(75, 50);

  it('sensible_only only when ESHF ≥ 99.5% or there is no net cooling load', () => {
    expect(calculateRequiredADP(75, gr, 99500, 500).type).toBe('sensible_only');
    expect(calculateRequiredADP(75, gr, 100000, 0).type).toBe('sensible_only');
    expect(calculateRequiredADP(75, gr, 100000, -20000).type).toBe('sensible_only'); // humidification
    expect(calculateRequiredADP(75, gr, 0, 0).type).toBe('sensible_only');
    expect(calculateRequiredADP(75, gr, -5000, -1000).type).toBe('sensible_only');
  });

  it('invalid_input — NOT sensible_only — for non-numeric input (pre-2.4 false all-clear)', () => {
    for (const bad of [NaN, 'abc', '', Infinity]) {
      const res = calculateRequiredADP(75, bad, 60000, 40000);
      expect(res.type).toBe('invalid_input');
      expect(res.requiredADP).toBeNull();
      expect(Number.isNaN(res.eshf)).toBe(true);
    }
    expect(calculateRequiredADP(NaN, gr, 60000, 40000).type).toBe('invalid_input');
    expect(calculateRequiredADP(75, gr, NaN, 40000).type).toBe('invalid_input');
    expect(calculateRequiredADP(75, gr, 60000, NaN).type).toBe('invalid_input');
    expect(warnSpy).toHaveBeenCalled();
  });

  it('invalid_input for a room humidity ratio ≤ 0 or at/above saturation', () => {
    expect(calculateRequiredADP(75, 0, 60000, 40000).type).toBe('invalid_input');
    expect(calculateRequiredADP(75, -3, 60000, 40000).type).toBe('invalid_input');
    expect(calculateRequiredADP(75, calculateGrains(75, 100) + 1, 60000, 40000).type).toBe('invalid_input');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 7. Invalid input — current behaviour
// ─────────────────────────────────────────────────────────────────────────────
describe('calculateDewPoint input contract', () => {
  it('null for rh ≤ 0 and for non-numeric input (v2.4: NaN no longer returns a phantom 0°F)', () => {
    expect(calculateDewPoint(70, 0)).toBeNull();
    expect(calculateDewPoint(70, -5)).toBeNull();
    expect(calculateDewPoint(70, NaN)).toBeNull();
    expect(calculateDewPoint(70, '')).toBeNull();
    expect(calculateDewPoint('', 50)).toBeNull();
  });

  it('rh = 100 returns the dry-bulb', () => {
    expect(calculateDewPoint(70, 100)).toBe(70);
  });
});

describe('KNOWN HAZARDS — lenient fallbacks still in place (review item C2, staged)', () => {
  // These pin TODAY's behaviour so that changing it is a deliberate act. Each returns a
  // plausible number for missing data. Do not rely on any of them.
  it('missing RH → 0 gr/lb (bone-dry air); missing dry bulb → treated as 0°F', () => {
    expect(calculateGrains(70, '')).toBe(0);
    expect(calculateGrains('', 50)).toBe(0);
    expect(calculateEnthalpy('', 50)).toBeCloseTo(7.5786, 3); // 0°F + 50 gr/lb
    expect(calculateSpecificVolume('', 50)).toBeCloseTo(11.7212, 3);
  });

  it('RH above 100 is silently treated as 100; trailing garbage is silently ignored', () => {
    expect(calculateGrains(70, 150)).toBeCloseTo(calculateGrains(70, 100), 9);
    expect(calculateGrains('70abc', '50%')).toBeCloseTo(calculateGrains(70, 50), 9);
  });

  it('missing RH → wet bulb = dry bulb', () => {
    expect(calculateWetBulb(70, NaN)).toBe(70);
  });

  it('missing / negative elevation → sea level (a −1000 ft site is 3.7% higher pressure)', () => {
    expect(sitePressure('')).toBeCloseTo(1013.25, 6);
    expect(sitePressure(-1000)).toBeCloseTo(1013.25, 6);
  });
});