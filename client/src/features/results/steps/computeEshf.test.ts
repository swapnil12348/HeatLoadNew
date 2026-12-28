/**
 * steps/computeEshf.test.ts — verification suite for computeEshf.ts (v2.12)
 * The logging module is mocked so messages can be asserted.
 *
 * File location: client/src/features/results/steps/computeEshf.test.ts
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../rdsLogging', () => ({ _log: vi.fn(), _warn: vi.fn(), _err: vi.fn() }));

import { _warn, _err } from '../rdsLogging';
import { computeEshf } from './computeEshf';
import { calculateGrains, calculateRequiredADP } from '../../../utils/psychro';

const warn = vi.mocked(_warn);
const err = vi.mocked(_err);
beforeEach(() => {
  warn.mockClear();
  err.mockClear();
});

const NO_OA = { oaSensible: 0, oaLatent: 0 };
/** Room db/rh, sensible fraction of 100,000 BTU/hr, selected plant ADP. */
const run = (db: number, rh: number, eshf: number, adpF: number, grIn: number = calculateGrains(db, rh)) =>
  computeEshf({ grIn, dbInF: db }, 100000 * eshf, 100000 * (1 - eshf), NO_OA, adpF, db, 0);
const lastMessages = (m: typeof warn) => m.mock.calls.map((c) => String(c[0]));

describe('adpGap bands — current policy, pinned (a decision for you, see header OPEN ITEMS)', () => {
  const gr = calculateGrains(75, 50);
  const req = calculateRequiredADP(75, gr, 80000, 20000).requiredADP as number; // ≈ 50.8°F

  it.each([
    [-2, 'yes'],
    [0, 'yes'], // zero margin is "yes"
    [1.2, 'marginal'], // plant 1.2°F WARMER than required
    [3, 'marginal'],
    [3.1, 'insufficient'],
  ] as Array<[number, string]>)('plant ADP %f°F vs required → %s', (delta, expected) => {
    const r = run(75, 50, 0.8, req + delta);
    expect(r.eshfType).toBe('found');
    expect(r.requiredADP).toBe(req);
    expect(r.adpSufficient).toBe(expected);
  });

  it('returns grADP_sat for computeReheat to reuse', () => {
    expect(run(75, 50, 0.8, 48).grADP_sat).toBeCloseTo(calculateGrains(48, 100, 0), 9);
  });
});

describe('integration with calculateRequiredADP v2.4 (FIX-ADP-01 / 02)', () => {
  it('a latent-heavy room is no_solution, never not_applicable (was: sensible_only → not_applicable)', () => {
    const r = run(75, 50, 0.6, 45);
    expect(r.eshfType).toBe('no_solution');
    expect(r.requiredADP).toBeNull();
    expect(r.adpSufficient).toBe('no_solution');
    expect(r.eshfNote).toMatch(/does not meet the saturation curve/);
    expect(lastMessages(err).join('\n')).toMatch(/NO_SOLUTION/);
  });

  it('a dry room (dew point ≤ 32°F) is no_solution and says why — not "insufficient, required ADP=undefined"', () => {
    const r = run(70, 20, 0.9, 44);
    expect(r.adpSufficient).toBe('no_solution');
    expect(r.eshfNote).toMatch(/below freezing/);
    expect(lastMessages(err).join('\n')).toMatch(/below freezing/);
    expect(lastMessages(warn).join('\n')).not.toMatch(/undefined/);
  });

  it('invalid input is reported as no_solution with the reason — never not_applicable', () => {
    for (const grIn of [NaN, 0, -4]) {
      err.mockClear();
      const r = run(75, 50, 0.8, 50, grIn);
      expect(r.eshfType).toBe('invalid_input');
      expect(r.adpSufficient).toBe('no_solution');
      expect(r.requiredADP).toBeNull();
      expect(lastMessages(err).join('\n')).toMatch(/could not run/);
    }
    // a missing grIn property (call computeEshf directly: run() would apply its default)
    err.mockClear();
    const r = computeEshf({ dbInF: 75 }, 80000, 20000, NO_OA, 50, 75, 0);
    expect(r.eshfType).toBe('invalid_input');
    expect(r.adpSufficient).toBe('no_solution');
    expect(lastMessages(err).join('\n')).toMatch(/could not run/);
  });

  it('WARN-RDS-03 pre-check still catches a plant ADP warmer than the room dew point', () => {
    const r = run(75, 50, 0.8, 58);
    expect(r.eshfType).toBe('found');
    expect(r.adpSufficient).toBe('insufficient');
    expect(lastMessages(warn).join('\n')).toMatch(/PRE-CHECK/);
    expect(lastMessages(warn).join('\n')).toMatch(/required ADP=50\.\d°F/);
  });

  it('sensible_only → not_applicable only when the coil can dehumidify at all', () => {
    expect(run(75, 50, 0.999, 50).adpSufficient).toBe('not_applicable');
    expect(run(75, 50, 0.999, 60).adpSufficient).toBe('insufficient'); // pre-check
  });

  it('a selected ADP that is not a number is flagged, not passed', () => {
    const r = run(75, 50, 0.8, NaN);
    expect(r.adpSufficient).toBe('insufficient');
    expect(lastMessages(err).join('\n')).toMatch(/not a number/);
  });
});

describe('KNOWN HAZARDS — `|| 0` and untyped inputs (review item C2, staged)', () => {
  const grIn = calculateGrains(75, 50);

  it('missing loads become 0 → sensible_only → not_applicable', () => {
    const r = computeEshf({ grIn }, undefined as unknown as number, undefined as unknown as number, {}, 50, 75, 0);
    expect(r.eshfType).toBe('sensible_only');
    expect(r.adpSufficient).toBe('not_applicable');
  });

  it('a misspelt outdoor-air property is silently treated as 0', () => {
    const typo = computeEshf({ grIn }, 80000, 20000, { oaSensble: 30000, oaLatent: 30000 }, 50, 75, 0);
    const omitted = computeEshf({ grIn }, 80000, 20000, { oaLatent: 30000 }, 50, 75, 0);
    expect(typo.eshf).toBeCloseTo(omitted.eshf as number, 12); // EshfResult.eshf is number | null
  });
});