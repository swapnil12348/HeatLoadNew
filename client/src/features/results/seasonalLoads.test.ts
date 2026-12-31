/**
 * seasonalLoads.test.ts — verification suite for seasonalLoads.ts (v2.4)
 * The two envelope modules are mocked (envelope gain 10,000 BTU/hr; infiltration 2,000 sensible /
 * 500 latent / 100 CFM), so these tests cover the arithmetic and policy in THIS file.
 * Expected values are hand calculations, shown in the comments.
 *
 * Scenario: room 22°C (71.6°F) / 45%RH, 1000 ft², 4 people (250 / 200 BTU/hr each), 1.5 W/ft² lighting,
 * 10 kW equipment (80% sensible, 20% latent, diversity 0.5).
 *
 * File location: client/src/features/results/seasonalLoads.test.ts
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../utils/envelopeAggregator', () => ({ calcTotalEnvelopeGain: vi.fn(() => 10000) }));
vi.mock('../../utils/envelopeCalc', () => ({ calcInfiltrationGain: vi.fn(() => ({ sensible: 2000, latent: 500, cfm: 100 })) }));

import { calcTotalEnvelopeGain } from '../../utils/envelopeAggregator';
import { calcInfiltrationGain } from '../../utils/envelopeCalc';
import { calculateGrains } from '../../utils/psychro';
import { KW_TO_BTU_HR } from '../../utils/units';
import { calculateSeasonLoad, type Season } from './seasonalLoads';

const envGain = vi.mocked(calcTotalEnvelopeGain);
const infil = vi.mocked(calcInfiltrationGain);
const spyWarn = () => vi.spyOn(console, 'warn').mockImplementation(() => {});
const spyLog = () => vi.spyOn(console, 'log').mockImplementation(() => {});
const spyGroup = () => vi.spyOn(console, 'group').mockImplementation(() => {});
let warn: ReturnType<typeof spyWarn>;
let log: ReturnType<typeof spyLog>;
let group: ReturnType<typeof spyGroup>;
beforeEach(() => {
  vi.clearAllMocks();
  warn = spyWarn();
  log = spyLog();
  group = spyGroup();
  vi.spyOn(console, 'groupEnd').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const FULL = { outside: { summer: { db: 104, rh: 30 }, monsoon: { db: 92, rh: 75 }, winter: { db: 41, rh: 55 } } };
const ENV = {
  internalLoads: {
    people: { count: 4, sensiblePerPerson: 250, latentPerPerson: 200 },
    lights: { wattsPerSqFt: 1.5, useSchedule: 100, ballastFactor: 1.0 },
    equipment: { kw: 10, sensiblePct: 80, latentPct: 20, diversityFactor: 0.5 },
  },
};
const ROOM = { designTemp: 22, designRH: 45, ventCategory: 'general' };

interface Over { room?: any; env?: any; climate?: any; season?: Season; sd?: any; elev?: number; lat?: number; range?: number }
const run = (o: Over = {}) =>
  calculateSeasonLoad(
    o.room ?? ROOM, o.env === undefined ? ENV : o.env, o.climate ?? FULL, o.season ?? 'summer',
    o.sd ?? { safetyFactor: 10, ductHeatGain: 5 }, 1, o.elev ?? 0, 1000, 10000, o.lat ?? 28, o.range ?? 0
  );
const warned = () => warn.mock.calls.map((c) => String(c[1] ?? c[0])).join('\n');

describe('load components — hand calculation', () => {
  it('each component', () => {
    const r = run();
    expect(r.dbInF).toBeCloseTo(71.6, 9); // 22°C
    expect(r.envelopeGain).toBe(10000); // mocked
    expect(r.pplSens).toBe(1000); // 4 × 250
    expect(r.pplLat).toBe(800); // 4 × 200
    expect(r.lightsSens).toBeCloseTo(5118.21, 2); // 1.5 W/ft² × 1000 ft² × 3.41214
    expect(r.equipSens).toBeCloseTo(13648.57, 1); // 10 kW × 3412.14 × 0.8 × 0.5
    expect(r.equipLatent).toBeCloseTo(3412.14, 1); // 10 kW × 3412.14 × 0.2 × 0.5
    expect(r.infilSens).toBe(2000);
    expect(r.infilLat).toBe(500);
    expect(r.infilCFM).toBe(100);
    expect(r.rawSensible).toBeCloseTo(31766.78, 1); // 10,000 + 1,000 + 5,118.21 + 13,648.57 + 2,000
    expect(r.rawLatent).toBeCloseTo(4712.14, 1); // 800 + 3,412.14 + 500
  });

  it('diversity factor scales equipment: 1.0 doubles it', () => {
    const r = run({ env: { internalLoads: { equipment: { kw: 10, sensiblePct: 80, latentPct: 20, diversityFactor: 1 } } } });
    expect(r.equipSens).toBeCloseTo(27297.13, 1);
  });
});

describe('safety policy — sensible only, additive, pharma × 1.25', () => {
  it('10% safety + 5% duct = × 1.15 (additive, not 1.155): ersh 36,532, erlh unchanged 4,712', () => {
    const r = run();
    expect(r.safetyMult).toBeCloseTo(1.15, 12);
    expect(r.gmpSafetyMult).toBe(1);
    expect(r.ersh).toBe(36532);
    expect(r.erlh).toBe(4712);
  });

  it("pharma rooms get a further × 1.25 on sensible only: ersh 45,665 (1.4375 overall)", () => {
    const r = run({ room: { ...ROOM, ventCategory: 'pharma' } });
    expect(r.gmpSafetyMult).toBe(1.25);
    expect(r.ersh).toBe(45665);
    expect(r.erlh).toBe(4712);
  });

  it('safetyFactor 0 is respected, not replaced by 10 (CRIT-SL-03)', () => {
    const r = run({ sd: { safetyFactor: 0 } });
    expect(r.safetyMult).toBe(1);
    expect(r.ersh).toBe(31767);
  });

  it('a blank safetyFactor defaults to 10 and a blank ductHeatGain to 0', () => {
    const r = run({ sd: { safetyFactor: '' } });
    expect(r.safetyMult).toBeCloseTo(1.1, 12);
    expect(r.ersh).toBe(34943);
  });
});

describe('room humidity', () => {
  it('designRH = 0 is used as 0, not replaced by 50% (CRIT-SL-01)', () => {
    const r = run({ room: { ...ROOM, designRH: 0 } });
    expect(r.grIn).toBe(0);
    expect(infil.mock.calls[0][5]).toBe(0); // grIn handed to the infiltration calculation
  });
});

describe('arguments handed to the envelope modules', () => {
  it('envelope gain: (elements, climate, dbInF, season, latitude, dailyRange)', () => {
    run({ season: 'monsoon', lat: 19, range: 12 });
    const c = envGain.mock.calls[0];
    expect(c[1]).toBe(FULL);
    expect(c[2]).toBeCloseTo(71.6, 9);
    expect(c[3]).toBe('monsoon');
    expect(c[4]).toBe(19);
    expect(c[5]).toBe(12);
  });

  it('infiltration: outdoor dry-bulb and humidity ratio come from the season entry, at site elevation', () => {
    const r = run({ season: 'summer', elev: 5280 });
    const c = infil.mock.calls[0];
    expect(c[2]).toBe(10000); // volume
    expect(c[3]).toBe(104); // dbOut
    expect(c[4]).toBeCloseTo(71.6, 9);
    expect(c[6]).toBeCloseTo(calculateGrains(104, 30, 5280), 9); // grOut
    expect(c[7]).toBe(5280);
    expect(r.grOut).toBeCloseTo(calculateGrains(104, 30, 5280), 9);
    expect(r.grains).toBe(r.grOut);
  });
});

describe('missing climate data (FIX-SL-05): same defaults as outdoorAirLoad, and a warning that does not depend on LOG_SL', () => {
  const MISSING: Array<{ season: Season; climate: any; db: number; rh: number }> = [
    { season: 'winter', climate: { outside: { summer: FULL.outside.summer } }, db: 45, rh: 30 },
    { season: 'monsoon', climate: { outside: { summer: FULL.outside.summer } }, db: 92, rh: 75 },
    { season: 'summer', climate: {}, db: 95, rh: 40 },
  ];
  it.each(MISSING)('$season key absent → $db°F / $rh RH (was 95°F / 40% for every season)', ({ season, climate, db, rh }) => {
    const r = run({ season, climate });
    expect(infil.mock.calls[0][3]).toBe(db);
    expect(r.grOut).toBeCloseTo(calculateGrains(db, rh, 0), 9);
    expect(warned()).toMatch(new RegExp(`DIAG-SL-01 \\[${season}\\]`));
    expect(warned()).toMatch(/NOT project data/);
  });

  it('a blank winter dry-bulb takes the winter default, not 95°F', () => {
    run({ season: 'winter', climate: { outside: { winter: { db: '', rh: 30 } } } });
    expect(infil.mock.calls[0][3]).toBe(45);
    expect(warned()).toMatch(/dry-bulb/);
  });

  it('complete climate data: nothing defaulted, no warning', () => {
    for (const season of ['summer', 'monsoon', 'winter'] as Season[]) run({ season });
    expect(warned()).not.toMatch(/DIAG-SL-01/);
  });
});

describe('invalid room inputs: still defaulted, now announced (FIX-SL-06)', () => {
  it('designTemp that is not a number → 72°F with a warning', () => {
    const r = run({ room: { ...ROOM, designTemp: '' } });
    expect(r.dbInF).toBe(72);
    expect(warned()).toMatch(/designTemp/);
  });

  it('designRH that is not a number → 50%RH with a warning (computeRdsRow uses humidificationTarget instead)', () => {
    const r = run({ room: { ...ROOM, designRH: '' } });
    expect(r.grIn).toBeCloseTo(calculateGrains(71.6, 50, 0), 9);
    expect(warned()).toMatch(/designRH/);
  });
});

describe('KNOWN HAZARDS — current behaviour, pinned (see review)', () => {
  it('a blank people count is zero people', () => {
    const r = run({ env: { internalLoads: { people: { count: '' } } } });
    expect(r.pplSens).toBe(0);
    expect(r.pplLat).toBe(0);
  });

  it('a blank equipment diversity factor silently becomes 0.75 — a 25% cut of the process load', () => {
    const r = run({ env: { internalLoads: { equipment: { kw: 10, sensiblePct: 80, latentPct: 20 } } } });
    expect(r.equipSens).toBeCloseTo(10 * KW_TO_BTU_HR * 0.8 * 0.75, 6); // 20,472.85
  });

  it('the margin goes on sensible only, so ESHF inputs built from ersh/erlh are inflated; rawSensible / rawLatent are the honest pair', () => {
    const r = run({ room: { ...ROOM, ventCategory: 'pharma' } });
    const honest = r.rawSensible / (r.rawSensible + r.rawLatent);
    const inflated = r.ersh / (r.ersh + r.erlh);
    expect(honest).toBeCloseTo(0.8707, 3);
    expect(inflated).toBeCloseTo(0.9065, 3);
  });
});

describe('logging', () => {
  it('the trace is off by default (LOG_SL = false): no console.log, no console.group', () => {
    run();
    expect(log).not.toHaveBeenCalled();
    expect(group).not.toHaveBeenCalled();
  });
});