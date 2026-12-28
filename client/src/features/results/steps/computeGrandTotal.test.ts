/**
 * steps/computeGrandTotal.test.ts — verification suite for computeGrandTotal.ts (unchanged source)
 * Expected values are hand calculations (shown in the comments). The logging module is mocked.
 *
 * File location: client/src/features/results/steps/computeGrandTotal.test.ts
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../rdsLogging', () => ({ _log: vi.fn(), _warn: vi.fn(), _err: vi.fn(), _badNum: vi.fn() }));

import { _log, _warn, _err, _badNum } from '../rdsLogging';
import { SEASONS_LIST, type Season } from '../rdsTypes';
import { KW_TO_BTU_HR } from '../../../utils/units';
import { computeGrandTotal } from './computeGrandTotal';

const log = vi.mocked(_log);
const warn = vi.mocked(_warn);
const err = vi.mocked(_err);
const badNum = vi.mocked(_badNum);
beforeEach(() => vi.clearAllMocks());

const SEASON_RESULTS: Record<string, number> = {
  ershOn_summer: 100000, erlhOn_summer: 20000,
  ershOn_monsoon: 90000, erlhOn_monsoon: 40000,
  ershOn_winter: 30000, erlhOn_winter: 0,
};
const OA_LOADS: Record<string, any> = {
  summer: { oaTotal: 40000, oaSensible: 25000, oaLatent: 10000 },
  monsoon: { oaTotal: 60000, oaSensible: 15000, oaLatent: 40000 },
  winter: { oaTotal: -20000, oaSensible: -20000, oaLatent: 0 },
};
// season totals (ERSH + ERLH + oaTotal): summer 160,000 · monsoon 190,000 · winter 10,000
const call = (over: Partial<{
  seasonResults: Record<string, number>; oaLoads: Record<string, any>; sd: any;
  supplyAir: number; adpF: number; dbInF: number; bf: number; peakCFM: Season;
}> = {}) =>
  computeGrandTotal(
    over.seasonResults ?? SEASON_RESULTS, over.oaLoads ?? OA_LOADS, over.sd ?? { fanHeat: 5, returnFanHeat: 5 },
    over.supplyAir ?? 10000, over.adpF ?? 44, over.dbInF ?? 70, over.bf ?? 0.1, 1.08, over.peakCFM ?? 'summer', 'R1'
  );

describe('peak cooling season selection', () => {
  it('canonical order', () => expect(SEASONS_LIST).toEqual(['summer', 'monsoon', 'winter']));

  it('picks the season with the largest ERSH + ERLH + oaTotal, and logs when it differs from the CFM season', () => {
    const r = call({ peakCFM: 'summer' });
    expect(r.peakCoolingSeason).toBe('monsoon');
    expect(r.peakErshForCap).toBe(90000);
    expect(r.peakErlhForCap).toBe(40000);
    expect(r.oaPeak).toBe(OA_LOADS.monsoon);
    expect(log.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/⚡ peakCFMSeason \(summer\) ≠ peakCoolingSeason \(monsoon\)/);
  });

  it('a tie keeps the CFM season', () => {
    const tied = { ...OA_LOADS, monsoon: { oaTotal: 30000, oaSensible: 15000, oaLatent: 15000 } }; // monsoon total = 160,000 = summer
    expect(call({ oaLoads: tied, peakCFM: 'summer' }).peakCoolingSeason).toBe('summer');
    expect(call({ oaLoads: tied, peakCFM: 'monsoon' }).peakCoolingSeason).toBe('monsoon');
  });

  it('winter (net heating) is never the cooling peak', () => {
    expect(call({ peakCFM: 'winter' }).peakCoolingSeason).toBe('monsoon');
  });
});

describe('fan heat proxy and grand total — hand calculations', () => {
  // coil base = 1.08 × 10,000 CFM × (70 − 44)°F × (1 − 0.10) = 252,720 BTU/hr
  // supply fan = 5% × 252,720 = 12,636 ; return fan = 5% of the supply fan heat = 631.8 → 632
  const r = call();

  it('supply and return fan heat', () => {
    expect(r.supplyFanHeatBTU).toBe(12636);
    expect(r.returnFanHeatBTU).toBe(632);
  });

  it('grand total = ERSH + ERLH + oaTotal + both fans (monsoon: 90,000 + 40,000 + 60,000 + 12,636 + 632)', () => {
    expect(r.grandTotal).toBe(203268);
  });

  it('grandTotalSensible = ERSH + oaSensible + both fans', () => {
    expect(r.grandTotalSensible).toBe(118268); // 90,000 + 15,000 + 12,636 + 632
  });

  it('coilLoadBTU EXCLUDES the supply fan heat (HIGH-RDS-02) but keeps the return fan', () => {
    expect(r.coilLoadBTU).toBe(190632); // 90,000 + 40,000 + 60,000 + 632
  });

  it('unit fields: "Blow" is BTU/hr, "Draw" and returnFanHeat are kW — same heat, different units', () => {
    expect(r.supplyFanHeatBlow).toBe(r.supplyFanHeatBTU);
    expect(r.supplyFanHeatDraw).toBeCloseTo(12636 / KW_TO_BTU_HR, 2); // 3.70 kW
    expect(r.returnFanHeat).toBeCloseTo(632 / KW_TO_BTU_HR, 2); // 0.19 kW
  });

  it('invalid fan-heat percentages fall back to 5% and warn', () => {
    const d = call({ sd: { fanHeat: '', returnFanHeat: 'x' } });
    expect(d.supplyFanHeatBTU).toBe(12636);
    expect(d.returnFanHeatBTU).toBe(632);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('audits every load term through _badNum', () => {
    call(); // inside the test: the mocks are cleared before each test, after the describe body has run
    expect(badNum.mock.calls.map((c) => c[1])).toEqual(['peakErshForCap', 'peakErlhForCap', 'oaPeak.oaTotal', 'grandTotal']);
  });
});

describe('KNOWN HAZARDS — current behaviour, pinned (see review)', () => {
  it('fan heat is a % of coil sensible capacity, so it follows coil ΔT, not fan static pressure (1.26 BTU/hr/CFM here)', () => {
    const warmCoil = call({ adpF: 44 });
    const coldCoil = call({ adpF: 34 }); // same fan, 10°F colder coil
    expect(warmCoil.supplyFanHeatBTU / 10000).toBeCloseTo(1.26, 2);
    expect(coldCoil.supplyFanHeatBTU).toBe(17496); // 1.08 × 10,000 × 36 × 0.9 × 5%
    // The fan law gives ≈ 1.3 / 2.6 / 4.0 BTU/hr per CFM at 2 / 4 / 6 inWG total static (fan 0.65, motor 0.93).
  });

  it('Math.abs hides ADP ≥ dry-bulb: fan heat stays positive although resolveAdp says it "will be 0"', () => {
    expect(call({ adpF: 80, dbInF: 70 }).supplyFanHeatBTU).toBe(4860); // |1.08 × 10,000 × (−10) × 0.9| × 5%
  });

  it('missing season data propagates as NaN — only _badNum reports it, _err does not fire', () => {
    const r = call({ seasonResults: {} });
    expect(Number.isNaN(r.grandTotal)).toBe(true);
    expect(badNum).toHaveBeenCalled();
    expect(err).not.toHaveBeenCalled();
  });

  it('a non-positive grand total is an error', () => {
    const zero = { ershOn_summer: 0, erlhOn_summer: 0, ershOn_monsoon: 0, erlhOn_monsoon: 0, ershOn_winter: 0, erlhOn_winter: 0 };
    const none = { summer: { oaTotal: 0, oaSensible: 0, oaLatent: 0 }, monsoon: { oaTotal: 0, oaSensible: 0, oaLatent: 0 }, winter: { oaTotal: 0, oaSensible: 0, oaLatent: 0 } };
    call({ seasonResults: zero, oaLoads: none, supplyAir: 0 });
    expect(err).toHaveBeenCalled();
  });

  it('throws if the peak season has no OA load object', () => {
    expect(() => call({ oaLoads: {} })).toThrow();
  });

  it('warns when the proxy gives < 0.5 BTU/hr per CFM (e.g. a ~0°F coil ΔT)', () => {
    call({ adpF: 69.9, dbInF: 70 });
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toMatch(/HIGH-RDS-01/);
  });
});