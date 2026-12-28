/**
 * constants/ashrae.test.ts — consistency checks for constants/ashrae.ts
 * Not a check that the values are RIGHT for your standard edition — a check that the file
 * does not contradict itself or utils/units.ts.
 *
 * File location: client/src/constants/ashrae.test.ts
 */
import { describe, it, expect } from 'vitest';
import ASHRAE, { AIR_MASS_FACTOR } from './ashrae';
import * as U from '../utils/units';

const rel = (a: number, b: number): number => Math.abs(a / b - 1);

describe('duplicated unit constants agree with utils/units.ts', () => {
  it('exact ones are identical', () => {
    expect(ASHRAE.GR_PER_LB).toBe(U.GR_PER_LB);
    expect(ASHRAE.BTU_PER_TON).toBe(U.BTU_PER_TON);
  });

  it('rounded ones agree to 2e-6 (ashrae.ts calls 10.7639 "exact"; it is 1/0.3048² = 10.76391042)', () => {
    expect(rel(ASHRAE.M2_TO_FT2, U.M2_TO_FT2)).toBeLessThan(2e-6);
    expect(rel(ASHRAE.BTU_PER_WATT, U.W_TO_BTU_HR)).toBeLessThan(2e-6);
    expect(rel(ASHRAE.W_PER_FT2_TO_BTU, U.W_TO_BTU_HR)).toBeLessThan(2e-6);
    expect(rel(ASHRAE.KW_TO_BTU, U.KW_TO_BTU_HR)).toBeLessThan(2e-6);
  });
});

describe('psychrometric factors are consistent with their documented derivation', () => {
  it('AIR_MASS_FACTOR = 60 min/hr × 0.075 lb/ft³', () => {
    expect(AIR_MASS_FACTOR).toBeCloseTo(60 * 0.075, 12);
  });

  it('LATENT_FACTOR_LB = 60 × 0.075 × LATENT_HFG_BTU_LB (4774.5 → 4775)', () => {
    expect(rel(ASHRAE.LATENT_FACTOR_LB, 60 * 0.075 * ASHRAE.LATENT_HFG_BTU_LB)).toBeLessThan(2e-4);
  });

  // KNOWN INCONSISTENCY — flips to a failure (remove `.fails`) once the two factors agree.
  // 0.68 gr basis × 7000 = 4760, but LATENT_FACTOR_LB was "corrected" 4760 → 4775 in v2.1 and the
  // gr-basis factor was left at 0.68 (4775 / 7000 = 0.6821). A load computed on one basis differs
  // from the same load on the other by 0.3%.
  it.fails('LATENT_FACTOR_SEA_LEVEL (gr/lb) and LATENT_FACTOR_LB (lb/lb) describe the same physics', () => {
    expect(rel((ASHRAE.LATENT_FACTOR_SEA_LEVEL * ASHRAE.GR_PER_LB), ASHRAE.LATENT_FACTOR_LB)).toBeLessThan(1e-3);
  });

  it('the sea-level factors are the dry-air standard-air values (1.08 and 0.68)', () => {
    expect(ASHRAE.SENSIBLE_FACTOR_SEA_LEVEL).toBe(1.08);
    expect(ASHRAE.LATENT_FACTOR_SEA_LEVEL).toBe(0.68);
  });
});

describe('table internal consistency', () => {
  it('PEOPLE_LOADS totals are sensible + latent, and the seated aliases match', () => {
    for (const [name, l] of Object.entries(ASHRAE.PEOPLE_LOADS)) {
      expect(l.sensible + l.latent, name).toBe(l.total);
    }
    expect(ASHRAE.PEOPLE_SENSIBLE_SEATED).toBe(ASHRAE.PEOPLE_LOADS.SEATED_OFFICE.sensible);
    expect(ASHRAE.PEOPLE_LATENT_SEATED).toBe(ASHRAE.PEOPLE_LOADS.SEATED_OFFICE.latent);
  });

  it('motor heat fractions out-of-space + driven-out-of-space sum to 1', async () => {
    const { MOTOR_HEAT_FRACTIONS: m } = await import('./ashrae');
    expect(m.MOTOR_OUT_SPACE + m.MOTOR_IN_SPACE_DRIVEN_OUT).toBeCloseTo(1, 12);
  });

  it('desiccant default is the −40 °F = −40 °C point', () => {
    expect(ASHRAE.DEFAULT_DESICCANT_LEAVING_DP_F).toBe(-40);
  });
});