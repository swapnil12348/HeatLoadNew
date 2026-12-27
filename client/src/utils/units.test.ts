/**
 * units.test.ts — verification suite for units.ts (v2.2)
 *
 * Expected values are literature / definitional values (international foot, IT BTU,
 * US gallon, standard atmosphere), not copies of the constants under test.
 *
 * File location: client/src/utils/units.test.ts
 */
import { describe, it, expect } from 'vitest';
import * as U from './units';

const rel = (a: number, b: number): number => Math.abs(a / b - 1);

describe('constants match their definitions', () => {
  it('length, area, volume (international foot = 0.3048 m exactly)', () => {
    expect(U.FT_TO_M).toBe(0.3048);
    expect(U.FT_TO_MM).toBe(304.8);
    expect(U.M2_TO_FT2).toBeCloseTo(10.763910417, 8);
    expect(U.M3_TO_FT3).toBeCloseTo(35.314666721, 8);
    expect(U.inchToMm(1)).toBe(25.4);
  });

  it('energy and power (BTU(IT) = 1055.05585262 J; 1 TR = 12,000 BTU/hr)', () => {
    expect(U.W_TO_BTU_HR).toBeCloseTo(3.412141633, 8);
    expect(U.KW_TO_BTU_HR).toBeCloseTo(3412.141633, 5);
    expect(U.trToKw(1)).toBeCloseTo(3.516852842, 7);
    expect(U.kwToTr(3.516852842)).toBeCloseTo(1, 8);
  });

  it('airflow', () => {
    expect(U.M3S_TO_CFM).toBeCloseTo(2118.880003, 5);
    expect(U.LS_TO_CFM).toBeCloseTo(2.118880003, 8);
    expect(U.cfmToLs(1000)).toBeCloseTo(471.947443, 4);
  });

  it('pressure (standard atmosphere = 101,325 Pa = 29.9213 inHg)', () => {
    expect(U.IN_HG_TO_PA).toBe(3386.389);
    expect(U.HPA_TO_IN_HG).toBeCloseTo(0.0295299802, 9); // 100 / 3386.389
    expect(U.hpaToInHg(1013.25)).toBeCloseTo(29.9213, 3);
    expect(U.inHgToHpa(29.9213)).toBeCloseTo(1013.25, 2);
    expect(U.inWgToPa(1)).toBe(249.089);
  });

  it('mass and volumetric flow', () => {
    expect(U.LB_TO_KG).toBe(0.45359237);
    expect(U.lbPerHrToKgPerHr(100)).toBeCloseTo(45.359237, 6);
    expect(U.gpmToLpm(1)).toBeCloseTo(3.785411784, 9);
  });

  it('humidity (7000 gr/lb; 1 g/kg = 7 gr/lb exactly)', () => {
    expect(U.GR_PER_LB).toBe(7000);
    expect(U.gPerKgToGrPerLb(1)).toBe(7);
    expect(U.gPerKgToGrPerLb(9.3)).toBeCloseTo(65.1, 6);
    expect(U.kgPerKgToGrPerLb(0.0093)).toBeCloseTo(65.1, 6);
    expect(U.grToLb(7000)).toBe(1);
  });
});

describe('round trips', () => {
  const PAIRS: Array<[string, (x: number) => number, (x: number) => number]> = [
    ['m² ↔ ft²', U.m2ToFt2, U.ft2ToM2],
    ['m³ ↔ ft³', U.m3ToFt3, U.ft3ToM3],
    ['W ↔ BTU/hr', U.wToBtuHr, U.btuHrToW],
    ['kW ↔ BTU/hr', U.kwToBtuHr, U.btuHrToKw],
    ['TR ↔ BTU/hr', U.trToBtuHr, U.btuHrToTr],
    ['TR ↔ kW', U.trToKw, U.kwToTr],
    ['gr/lb ↔ lb/lb', U.grToLb, U.lbToGr],
    ['g/kg ↔ gr/lb', U.gPerKgToGrPerLb, U.grPerLbToGPerKg],
    ['kg/kg ↔ gr/lb', U.kgPerKgToGrPerLb, U.grPerLbToKgPerKg],
    ['m³/s ↔ CFM', U.m3sToCfm, U.cfmToM3s],
    ['L/s ↔ CFM', U.lsToCfm, U.cfmToLs],
    ['inHg ↔ Pa', U.inHgToPa, U.paToInHg],
    ['inWG ↔ Pa', U.inWgToPa, U.paToInWg],
    ['hPa ↔ Pa', U.hpaToPa, U.paToHpa],
    ['hPa ↔ inHg', U.hpaToInHg, U.inHgToHpa],
    ['GPM ↔ L/min', U.gpmToLpm, U.lpmToGpm],
    ['lb/hr ↔ kg/hr', U.lbPerHrToKgPerHr, U.kgPerHrToLbPerHr],
    ['ft ↔ mm', U.ftToMm, U.mmToFt],
    ['in ↔ mm', U.inchToMm, U.mmToInch],
  ];

  it.each(PAIRS)('%s', (_name, fwd, inv) => {
    for (const x of [0.001, 1, 12.34, 98765.4]) {
      expect(rel(inv(fwd(x)), x)).toBeLessThan(1e-12);
    }
  });
});

describe('temperature', () => {
  it('known points', () => {
    expect(U.fToC(212)).toBeCloseTo(100, 10);
    expect(U.fToC(32)).toBe(0);
    expect(U.fToC(-40)).toBeCloseTo(-40, 10);
    expect(U.cToF(100)).toBeCloseTo(212, 10);
    expect(U.cToF(-40)).toBeCloseTo(-40, 10);
    expect(U.cToF(21.1111111)).toBeCloseTo(70, 5);
    expect(U.fToC('70')).toBeCloseTo(21.1111, 3);
  });

  it('invalid input returns null — never (0 − 32) × 5/9 = −17.78°C', () => {
    for (const bad of [null, undefined, '', 'abc', NaN]) {
      expect(U.fToC(bad as unknown as number)).toBeNull();
      expect(U.cToF(bad as unknown as number)).toBeNull();
    }
  });

  it('temperature DIFFERENCES carry no 32° offset', () => {
    expect(U.deltaFToDeltaC(18)).toBeCloseTo(10, 12);
    expect(U.deltaCToDeltaF(10)).toBeCloseTo(18, 12);
    expect(U.deltaFToDeltaC(0)).toBe(0);
    expect(U.deltaFToDeltaC(null)).toBeNull();
    expect(U.fToC(18)).toBeCloseTo(-7.7778, 3); // what you would wrongly get from fToC on a ΔT
  });
});

describe('ton of refrigeration and display formatters', () => {
  it('TR / MBH', () => {
    expect(U.btuHrToTr(12000)).toBe(1);
    expect(U.trToBtuHr(2.5)).toBe(30000);
    expect(U.btuHrToMbh(12000)).toBe(12);
  });

  it('formatters', () => {
    expect(U.formatTR(12000)).toBe('1.00 TR');
    expect(U.formatKW(U.KW_TO_BTU_HR)).toBe('1.00 kW');
    expect(U.formatArea(10, 0)).toBe('108 ft²'); // 107.64 ft², no grouping separator below 1000
  });
});

describe('KNOWN HAZARD — num() maps missing / invalid input to 0 (review item C2, staged)', () => {
  // Pins TODAY's behaviour so that changing it is a deliberate act (see the HAZARD note in units.ts).
  it.each([undefined, null, '', 'abc', NaN])('m2ToFt2(%s) is 0 — a blank area looks like a valid 0 ft² room', (bad) => {
    expect(U.m2ToFt2(bad as unknown as number)).toBe(0);
  });

  it('trailing garbage is silently accepted: "12abc" is read as 12', () => {
    expect(U.m2ToFt2('12abc')).toBeCloseTo(12 * U.M2_TO_FT2, 9);
  });

  it('every num()-based converter behaves the same way', () => {
    const lenient: Array<(x: number) => number> = [
      U.ft2ToM2, U.m3ToFt3, U.wToBtuHr, U.kwToTr, U.btuHrToTr, U.cfmToLs, U.lsToCfm, U.m3sToCfm,
      U.hpaToInHg, U.inHgToPa, U.gpmToLpm, U.lbPerHrToKgPerHr, U.gPerKgToGrPerLb, U.grToLb, U.ftToMm,
    ];
    for (const fn of lenient) {
      expect(fn(undefined as unknown as number)).toBe(0);
    }
  });
});