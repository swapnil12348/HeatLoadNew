/**
 * steps/resolveAdp.ts
 * STEP 2-02 — Resolve effective Apparatus Dew Point.
 *
 * Priority chain:
 *   1. ahu.adpMode === 'calculated'  → back-calculate from loads via thermalCFM
 *   2. ahu.adp > 0                  → per-AHU manual override
 *   3. systemDesign.adp             → project-level default
 *
 * v2.1 — audit trail (no numeric change):
 *   • 'calculated' mode uses calculateAdpFromLoadsDetailed(). If the ADP was CLAMPED
 *     (raw < 35°F or > dbIn − 2°F) or fell back to ASHRAE.DEFAULT_ADP (invalid input,
 *     no load), adpSource says so and an _err / _warn is logged. Before, adpSource read
 *     "calculated from loads" for a hard-coded 55°F.
 *   • A blank / 0 / non-numeric systemDesign.adp falls back to ASHRAE.DEFAULT_ADP
 *     (55°F, general occupancy). adpSource now says so and a _warn is logged.
 *     (ashrae.ts also has pharma 44°F / semiconductor 47°F defaults; this fallback never
 *     uses them.)
 *
 * peakErsh must be the EFFECTIVE room sensible heat (RSH + BF × OA sensible) for the
 * back-calculation to be exact — see psychro.ts v2.5 calculateAdpFromLoads.
 *
 * Reference: ASHRAE HOF 2021 Ch.18 §17   [citation to verify]
 */

import { calculateAdpFromLoadsDetailed } from '../../../utils/psychro';
// @ts-ignore
import { calculateAirQuantities } from '../airQuantities';
import ASHRAE from '../../../constants/ashrae';
import { _log, _warn, _err } from '../rdsLogging';
import type { AdpResolution } from '../rdsTypes';

export function resolveAdp(
  ahu:          any,
  systemDesign: any,
  peakErsh:     number,
  dbInF:        number,
  bf:           number,
  altCf:        number,
  elevation:    number | string,
  room:         any,
  envelope:     any,
  floorAreaFt2: number,
  volumeFt3:    number,
): AdpResolution {
  const projectAdpMode  = systemDesign?.adpMode || 'manual';
  const ahuAdpMode      = ahu?.adpMode || projectAdpMode;
  const projectAdpParsed = parseFloat(String(systemDesign?.adp));
  const projectAdpIsDefault = !projectAdpParsed; // NaN or 0 — same test the old `||` applied
  const projectAdp      = projectAdpParsed || ASHRAE.DEFAULT_ADP;
  const ahuAdpOverride  = parseFloat(String(ahu?.adp)) || 0;

  let adpF: number;
  let adpSource: string;

  if (ahuAdpMode === 'calculated') {
    // Preliminary air-quantity run with the project ADP to get a basis CFM.
    // ADP-01: use thermalCFM (not supplyAir) as back-calculation basis.
    const prelimSystemDesign = { ...systemDesign, adp: projectAdp };
    const prelimAirQty = calculateAirQuantities(
      room, envelope, ahu, prelimSystemDesign, altCf, elevation,
      peakErsh, floorAreaFt2, volumeFt3
    );
    const adpBasisCFM = prelimAirQty.thermalCFM > 0
      ? prelimAirQty.thermalCFM
      : prelimAirQty.supplyAir;

    const calc = calculateAdpFromLoadsDetailed(dbInF, peakErsh, adpBasisCFM, bf, elevation);
    adpF      = calc.adp;
    adpSource = `calculated from loads (basisCFM=${Math.round(adpBasisCFM)})`;
    if (calc.status !== 'ok') {
      adpSource += ` — ${calc.status.toUpperCase()}: ${calc.note}`;
      // A clamp at the cold end or any default means the ADP is NOT what the loads need.
      (calc.status === 'clamped_high' ? _warn : _err)(`STEP2-02: ${calc.note}`);
    }

  } else if (ahuAdpOverride > 0) {
    adpF      = ahuAdpOverride;
    adpSource = `per-AHU override (ahu.adp=${ahuAdpOverride})`;

  } else {
    adpF      = projectAdp;
    if (projectAdpIsDefault) {
      adpSource = `ASHRAE.DEFAULT_ADP fallback (${ASHRAE.DEFAULT_ADP}°F) — systemDesign.adp is blank or invalid`;
      _warn(`STEP2-02: ${adpSource}`);
    } else {
      adpSource = `project default (systemDesign.adp=${projectAdp})`;
    }
  }

  _log(`STEP2-02: adpMode=${ahuAdpMode}, adpF=${adpF.toFixed(1)}°F [${adpSource}]`);

  if (adpF < 40 || adpF > 65) {
    _warn(`STEP2-02: adpF=${adpF.toFixed(1)}°F is outside typical range 40–65°F`);
  }
  if (adpF >= dbInF) {
    _err(
      `STEP2-02: adpF=${adpF.toFixed(1)}°F ≥ dbInF=${dbInF.toFixed(1)}°F ` +
      `— coil cannot cool. supplyDT will be ≤0 and fan heat will be 0.`
    );
  }

  // Inject the resolved ADP back into systemDesign so downstream functions
  // (calculateAirQuantities, calculateHeatingHumid…) see a consistent value.
  const effectiveSystemDesign =
    adpF !== projectAdp ? { ...systemDesign, adp: adpF } : systemDesign;

  return { adpF, adpSource, effectiveSystemDesign, ahuAdpMode };
}