/**
 * steps/computeReheat.test.ts — verification suite for computeReheat.ts (v2.13)
 * Scenario: room 75°F/50%RH, Cs 1.08, Cl 0.68, 10,000 ft³. The logging module is mocked.
 *
 * File location: client/src/features/results/steps/computeReheat.test.ts
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../rdsLogging', () => ({
  _log: vi.fn(), _warn: vi.fn(), _err: vi.fn(), _badNum: vi.fn(() => false), _mustBeNumber: vi.fn(),
}));

import { _warn, _err } from '../rdsLogging';
import { calculateGrains } from '../../../utils/psychro';
import { computeReheat } from './computeReheat';

const warn = vi.mocked(_warn);
const err = vi.mocked(_err);
beforeEach(() => {
  warn.mockClear();
  err.mockClear();
});

const DB = 75;
const RH = 50;
const grIn = calculateGrains(DB, RH);
/** Sensible fraction of the line room → saturation(adp): the slope psychro.calculateRequiredADP inverts. */
const lineSlope = (adp: number): number => {
  const s = 1.08 * (DB - adp);
  const l = 0.68 * (grIn - calculateGrains(adp, 100));
  return s / (s + l);
};
const msgs = (m: typeof warn) => m.mock.calls.map((c) => String(c[0])).join('\n');

interface Opts {
  sens?: number; lat?: number; ersh?: number; erlh?: number; adp?: number; bf?: number;
  supplyAir?: number; thermalCFM?: number; grandTotal?: number; seasonCalcsExtra?: Record<string, any>;
}
const run = (o: Opts = {}) => {
  const sens = o.sens ?? 70000;
  const lat = o.lat ?? 30000;
  const adp = o.adp ?? 50;
  const bf = o.bf ?? 0.1;
  const raw = { rawSensible: sens, rawLatent: lat, grIn };
  return computeReheat(
    raw, { summer: raw, ...(o.seasonCalcsExtra ?? {}) },
    { ershOn_summer: o.ersh ?? sens, erlhOn_summer: o.erlh ?? lat },
    'summer', o.grandTotal ?? 150000, 140000, calculateGrains(adp, 100), adp, DB, bf,
    o.supplyAir ?? 5000, 'thermal', o.thermalCFM ?? 5000, 0, 10000, 1.08, 0.68, 'R1'
  );
};

describe('minESHF is the slope of the room → ADP line, independent of BF (FIX-RH-05)', () => {
  it.each([44, 50])('ADP %f°F', (adp) => {
    const exact = lineSlope(adp);
    for (const bf of [0.05, 0.06, 0.1, 0.15]) {
      expect(Math.abs(run({ adp, bf }).minESHF - exact), `bf ${bf}`).toBeLessThan(0.0006); // output is rounded to 3 dp
    }
  });
});

describe('reheat sizing', () => {
  it('reheat lifts the effective ESHF exactly to minESHF: (S × erth − ersh) / (1 − S)', () => {
    const r = run(); // roomESHF 0.70 against S(50°F) = 0.779
    const S = lineSlope(50);
    const expected = (S * 100000 - 70000) / (1 - S); // ≈ 35,981 BTU/hr
    expect(r.reheatRequired).toBe(true);
    expect(Math.abs(r.reheatBTU / expected - 1)).toBeLessThan(1e-9);
    expect((70000 + r.reheatBTU) / (70000 + r.reheatBTU + 30000)).toBeCloseTo(S, 9);
    expect(r.reheatKW).toBeCloseTo(r.reheatBTU / 3412.14, 1);
  });

  it('is the same for every BF — it used to fall 15% / 29% / 44% short at BF 0.05 / 0.10 / 0.15', () => {
    const base = run({ bf: 0.05 }).reheatBTU;
    for (const bf of [0.06, 0.1, 0.15]) expect(Math.abs(run({ bf }).reheatBTU / base - 1)).toBeLessThan(1e-9);
  });

  it('no reheat when the room is at least as sensible as the coil line (roomESHF 0.80 ≥ minESHF 0.779)', () => {
    const r = run({ sens: 100000, lat: 25000 });
    expect(r.reheatRequired).toBe(false);
    expect(r.reheatBTU).toBe(0);
    expect(r.roomESHF).toBeCloseTo(0.8, 3);
  });

  it('dry-coil guard: an ADP above the room dew point skips reheat and warns', () => {
    const r = run({ adp: 58 });
    expect(r.reheatRequired).toBe(false);
    expect(r.reheatBTU).toBe(0);
    expect(msgs(warn)).toMatch(/dry coil/);
  });

  it('supplyDT ≤ 0 (ADP at or above the room) is an error and minESHF falls back to 1', () => {
    const r = run({ adp: 76 });
    expect(err).toHaveBeenCalled();
    expect(r.minESHF).toBe(1);
    expect(r.reheatRequired).toBe(false);
  });
});

describe('revised totals and air quantities', () => {
  it('coolingCapTR = (grandTotal + reheat) / 12,000, a number; grandTotal already carries the supply-fan heat', () => {
    const r = run();
    expect(typeof r.coolingCapTR).toBe('number');
    expect(r.coolingCapTR).toBeCloseTo(parseFloat(((150000 + r.reheatBTU) / 12000).toFixed(2)), 9);
    expect(r.revisedGrandTotal).toBeCloseTo(150000 + r.reheatBTU, 6);
    expect(r.revisedCoilLoadBTU).toBeCloseTo(140000 + r.reheatBTU, 6);
  });

  it('reheat raises the thermal CFM to (ersh + reheat) / (Cs × supplyDT) and governs when it exceeds the supply air', () => {
    const lowSupply = run({ supplyAir: 3000, thermalCFM: 3000 });
    const supplyDT = 0.9 * (75 - 50); // 22.5°F
    const cfm = Math.ceil((70000 + lowSupply.reheatBTU) / (1.08 * supplyDT)); // ≈ 4,362
    expect(lowSupply.revisedThermalCFM).toBe(cfm);
    expect(lowSupply.finalSupplyAir).toBe(cfm);
    expect(lowSupply.finalSupplyAirGoverned).toBe('reheat');
    expect(lowSupply.finalCoilAir).toBe(Math.round(cfm * 0.9));
    expect(lowSupply.finalBypassAir).toBe(Math.round(cfm * 0.1));
    expect(lowSupply.finalSupplyAcph).toBeCloseTo((cfm * 60) / 10000, 1);

    const highSupply = run({ supplyAir: 5000, thermalCFM: 5000 });
    expect(highSupply.finalSupplyAir).toBe(5000); // reheat CFM 4,362 < 5,000
    expect(highSupply.finalSupplyAirGoverned).toBe('thermal');
  });
});

describe('KNOWN HAZARDS — current behaviour, pinned (see header OPEN ITEMS)', () => {
  it('only the ON loads of ONE season are read: ershOff_* and the other seasons change nothing', () => {
    const base = run();
    const other = { rawSensible: 20000, rawLatent: 90000, grIn };
    const withExtras = computeReheat(
      { rawSensible: 70000, rawLatent: 30000, grIn }, { summer: { rawSensible: 70000, rawLatent: 30000, grIn }, monsoon: other },
      { ershOn_summer: 70000, erlhOn_summer: 30000, ershOff_summer: 10000, erlhOff_summer: 30000, ershOn_monsoon: 20000, erlhOn_monsoon: 90000 },
      'summer', 150000, 140000, calculateGrains(50, 100), 50, DB, 0.1, 5000, 'thermal', 5000, 0, 10000, 1.08, 0.68, 'R1'
    );
    expect(withExtras.reheatBTU).toBe(base.reheatBTU);
  });

  it('part load: the same room needs 0 BTU/hr with the equipment ON and ≈ 28,300 BTU/hr with it OFF', () => {
    expect(run({ sens: 100000, lat: 25000 }).reheatBTU).toBe(0);
    const off = run({ sens: 60000, lat: 25000 });
    expect(off.reheatBTU).toBeGreaterThan(28000);
    expect(off.reheatBTU).toBeLessThan(28700);
  });

  it('reheatRequired can be true with reheatBTU = 0: the decision uses raw loads, the amount uses the margin-inflated ERSH', () => {
    // raw 77k sensible / 23k latent: roomESHF 0.77 < minESHF 0.779. ERSH × 1.4375 = 110.7k lifts the ratio past minESHF.
    const r = run({ sens: 77000, lat: 23000, ersh: 77000 * 1.4375, erlh: 23000 });
    expect(r.reheatRequired).toBe(true);
    expect(r.reheatBTU).toBe(0);
  });
});