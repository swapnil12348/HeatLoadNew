/**
 * steps/resolveAdp.test.ts — verification suite for resolveAdp.ts (v2.1)
 * airQuantities and the logging module are mocked.
 *
 * File location: client/src/features/results/steps/resolveAdp.test.ts
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../rdsLogging', () => ({ _log: vi.fn(), _warn: vi.fn(), _err: vi.fn() }));
vi.mock('../airQuantities', () => ({ calculateAirQuantities: vi.fn() }));

import { _warn, _err } from '../rdsLogging';
import { calculateAirQuantities } from '../airQuantities';
import ASHRAE from '../../../constants/ashrae';
import { resolveAdp } from './resolveAdp';

const warn = vi.mocked(_warn);
const err = vi.mocked(_err);
const airQty = vi.mocked(calculateAirQuantities);
beforeEach(() => {
  warn.mockClear();
  err.mockClear();
  airQty.mockReset();
  airQty.mockReturnValue({ thermalCFM: 3000, supplyAir: 3200 });
});

interface Opts { ahu?: any; sd?: any; ersh?: number; dbIn?: number; bf?: number }
const call = (o: Opts = {}) =>
  resolveAdp(o.ahu ?? {}, o.sd ?? {}, o.ersh ?? 60000, o.dbIn ?? 75, o.bf ?? 0.1, 1, 0, {}, {}, 1000, 10000);
const msgs = (m: typeof warn) => m.mock.calls.map((c) => String(c[0])).join('\n');

describe("'calculated' mode", () => {
  const sd = { adpMode: 'calculated', adp: 46 };

  it('back-calculates from loads: 75°F, 60,000 BTU/hr, 3000 CFM, BF 0.1 → 54.4°F, no errors', () => {
    const r = call({ sd });
    expect(r.adpF).toBe(54.4);
    expect(r.adpSource).toBe('calculated from loads (basisCFM=3000)');
    expect(err).not.toHaveBeenCalled();
    expect(r.effectiveSystemDesign).toEqual({ adpMode: 'calculated', adp: 54.4 });
    expect(sd.adp).toBe(46); // input not mutated
  });

  it('runs the preliminary air-quantity pass with the project ADP', () => {
    call({ sd });
    expect(airQty).toHaveBeenCalledTimes(1);
    expect(airQty.mock.calls[0][3]).toEqual({ adpMode: 'calculated', adp: 46 });
  });

  it('uses supplyAir as the basis when thermalCFM is 0', () => {
    airQty.mockReturnValue({ thermalCFM: 0, supplyAir: 3200 });
    const r = call({ sd });
    expect(r.adpSource).toBe('calculated from loads (basisCFM=3200)');
    expect(r.adpF).toBeCloseTo(75 - 60000 / (1.08 * 3200 * 0.9), 1);
  });

  it('CLAMPED_LOW: says so in adpSource and logs an error (was: "calculated from loads")', () => {
    const r = call({ sd, ersh: 200000 });
    expect(r.adpF).toBe(35);
    expect(r.adpSource).toMatch(/^calculated from loads \(basisCFM=3000\) — CLAMPED_LOW:/);
    expect(msgs(err)).toMatch(/below the 35°F minimum coil temperature/);
  });

  it('invalid load input: the default ADP is labelled as a default, not as "calculated" (was: a silent 55°F)', () => {
    const r = call({ sd, ersh: NaN });
    expect(r.adpF).toBe(ASHRAE.DEFAULT_ADP);
    expect(r.adpSource).toMatch(/DEFAULT_INVALID_INPUT/);
    expect(r.adpSource).toMatch(/NOT derived from this room's loads/);
    expect(err).toHaveBeenCalled();
  });

  it('CLAMPED_HIGH (near-zero load) warns but is not an error', () => {
    const r = call({ sd, ersh: 100 });
    expect(r.adpF).toBe(73);
    expect(r.adpSource).toMatch(/CLAMPED_HIGH/);
    expect(err).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });
});

describe('priority chain and defaults', () => {
  it('per-AHU adpMode overrides the project adpMode', () => {
    const r = call({ ahu: { adpMode: 'manual', adp: 48 }, sd: { adpMode: 'calculated', adp: 46 } });
    expect(r.adpF).toBe(48);
    expect(r.adpSource).toBe('per-AHU override (ahu.adp=48)');
    expect(airQty).not.toHaveBeenCalled();
  });

  it('project adpMode applies when the AHU has none', () => {
    expect(call({ sd: { adpMode: 'calculated', adp: 46 } }).adpSource).toMatch(/^calculated from loads/);
  });

  it('per-AHU override accepts a numeric string', () => {
    expect(call({ ahu: { adp: '48' } }).adpF).toBe(48);
  });

  it('project default: used as-is and effectiveSystemDesign is the same object', () => {
    const sd = { adp: 46 };
    const r = call({ sd });
    expect(r.adpF).toBe(46);
    expect(r.adpSource).toBe('project default (systemDesign.adp=46)');
    expect(r.effectiveSystemDesign).toBe(sd);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([[''], [0], ['abc'], [undefined]])(
    'a blank / invalid project ADP (%s) falls back to ASHRAE.DEFAULT_ADP and says so',
    (blank) => {
      const r = call({ sd: { adp: blank } });
      expect(r.adpF).toBe(ASHRAE.DEFAULT_ADP);
      expect(r.adpSource).toMatch(/ASHRAE\.DEFAULT_ADP fallback/);
      expect(msgs(warn)).toMatch(/blank or invalid/);
    }
  );

  it('ADP at or above the room dry-bulb is an error', () => {
    call({ ahu: { adp: 80 }, dbIn: 75 });
    expect(msgs(err)).toMatch(/coil cannot cool/);
  });

  it('ADP outside 40–65°F warns', () => {
    call({ ahu: { adp: 38 } });
    expect(msgs(warn)).toMatch(/outside typical range/);
  });
});