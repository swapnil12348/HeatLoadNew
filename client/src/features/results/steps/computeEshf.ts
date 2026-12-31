/**
 * steps/computeEshf.ts
 * STEP 4b / STEP6-01 — Effective Sensible Heat Factor and ADP sufficiency.
 *
 * Also computes grADP_sat (saturation humidity at ADP) here because:
 *   • the WARN-RDS-03 pre-check needs it (grADP_sat > grIn → dry coil)
 *   • computeReheat needs the same value for the minESHF denominator
 * Returning grADP_sat from this step avoids computing it twice.
 *
 * Changelog incorporated:
 *   WARN-RDS-03 (v2.11) — pre-check added: grADP_sat > grIn forces adpSufficient
 *     to 'insufficient' regardless of eshfType (masks infeasible coil design).
 *
 *   v2.12 — follows psychro.ts v2.4 (calculateRequiredADP FIX-ADP-01 / FIX-ADP-02):
 *     • 'invalid_input' (new) used to fall through to 'not_applicable' — a false
 *       all-clear. It is now reported as 'no_solution', with the reason in eshfNote
 *       and an _err. INTERIM: give it its own AdpSufficiency value and UI state.
 *     • 'no_solution' now outranks the WARN-RDS-03 pre-check. Dry rooms (room dew
 *       point ≤ 32°F) used to read 'insufficient — required ADP=undefined°F'; no
 *       chilled-water ADP can work there, and eshfNote says why (with the required
 *       below-freezing ADP). WARN-RDS-03 patched over the old 'sensible_only' false
 *       all-clear; it stays as a second line of defence.
 *     • Messages no longer print "undefined°F" when requiredADP is null.
 *
 * OPEN ITEMS (not changed here — need computeGrandTotal / outdoorAirLoad):
 *   • `|| 0` below turns a missing / NaN load into 0 BEFORE calculateRequiredADP can
 *     flag it, and peakCalcs / oaPeak are `any`, so a misspelt property is a silent 0.
 *   • The OA loads are added at 100%. The textbook ESHF line uses RSH + BF × OA (only
 *     the bypassed fraction). Room 75°F/50%, RSH 100k, RLH 25k, 1000 CFM OA, BF 0.1, with
 *     the OA loads exactly as outdoorAirLoad.ts returns them (oaLatent is floored at 0):
 *         humid OA 95°F/45%RH (112 gr/lb)   : textbook ADP 50.2°F  vs  as coded 43.0°F (7°F too cold)
 *         hot-dry OA 100°F/10%RH (28 gr/lb) : textbook ADP 51.5°F  vs  as coded 51.9°F (0.4°F)
 *     So the error is conservative and large in humid climates, small in dry ones.
 *     seasonalLoads.ts settles what ERSH / ERLH are: ERSH = raw room sensible × (1 + safety + duct)
 *     × 1.25 (pharma), ERLH = raw latent — a margin-inflated PLAIN room load, with no BF × OA share.
 *     The sensible-only margin also lifts the ESHF itself (room 75°F/50%, raw 70k sensible + 30k
 *     latent: required ADP 45.1°F; × 1.15 → 47.3°F; × 1.4375 → 49.6°F), so the humidity check
 *     should be built from rawSensible / rawLatent, which seasonalLoads already returns.
 *   • The ADP check sees ONE season: the peak-TOTAL one picked in computeGrandTotal
 *     (computeRdsRow calls computeEshf and computeReheat once each, with that season's loads). The
 *     season that stresses humidity control most can be another. Room 75°F/50%, 1000 CFM
 *     OA, BF 0.1; summer RSH 150k (OA 104°F/30%) vs monsoon RSH 100k (OA 92°F/75%), RLH 25k:
 *     summer total 230k > monsoon 220k, so summer is checked (textbook ADP 52.3°F) but
 *     monsoon needs 49.1°F — a 50°F plant passes the checked season and misses the other.
 *   • adpGap bands: 'marginal' = plant ADP 0–3°F WARMER than required, 'yes' includes
 *     a gap of exactly 0. Each °F of shortfall raises the room ≈ 1.4–2.0 %RH at 70°F.
 *
 * Reference: ASHRAE HOF 2021 Ch.18 §17.3   [citation to verify]
 */

import { calculateRequiredADP, calculateGrains } from '../../../utils/psychro';
import { _log, _warn, _err } from '../rdsLogging';
import type { AdpSufficiency, EshfResult } from '../rdsTypes';

export function computeEshf(
  peakCalcs:     any,      // season calcs for the CFM-peak season (has .grIn, .dbInF)
  peakErshForCap: number,  // from computeGrandTotal (cooling-peak season ERSH)
  peakErlhForCap: number,  // from computeGrandTotal (cooling-peak season ERLH)
  oaPeak:        any,      // OA load object for cooling-peak season
  adpF:          number,
  dbInF:         number,
  elevation:     number | string,
): EshfResult {

  // grADP_sat is returned so computeReheat can reuse it (see file header).
  const grADP_sat = calculateGrains(adpF, 100, elevation);

  const eshfTotalSensible = (peakErshForCap || 0) + (oaPeak.oaSensible || 0);
  const eshfTotalLatent   = (peakErlhForCap || 0) + (oaPeak.oaLatent   || 0);

  const eshfResult = calculateRequiredADP(
    dbInF, peakCalcs.grIn, eshfTotalSensible, eshfTotalLatent, elevation
  );

  const eshf        = eshfResult.eshf;
  const requiredADP = eshfResult.requiredADP;
  const eshfType    = eshfResult.type;
  const eshfNote    = eshfResult.note;

  const adpGap =
    eshfType === 'found' && requiredADP !== null
      ? parseFloat((adpF - requiredADP).toFixed(1))
      : null;

  // ── WARN-RDS-03 pre-check (v2.11) ────────────────────────────────────────
  // When grADP_sat > grIn the coil delivers supply air wetter than the room.
  const preCheckFailed = grADP_sat > peakCalcs.grIn;

  const adpSufficient: AdpSufficiency =
    eshfType === 'invalid_input' ? 'no_solution'    :  // v2.12: fail loud — never 'not_applicable'
    eshfType === 'no_solution'   ? 'no_solution'    :  // v2.12: outranks the pre-check (see header)
    preCheckFailed               ? 'insufficient'   :  // pre-check (WARN-RDS-03)
    eshfType === 'sensible_only' ? 'not_applicable' :
    adpGap === null              ? 'no_solution'    :  // unreachable for 'found'; fail loud
    Number.isNaN(adpGap)         ? 'insufficient'   :  // selected ADP is not a number
    adpGap <= 0                  ? 'yes'            :
    adpGap <= 3                  ? 'marginal'       :
                                   'insufficient';

  _log(
    `STEP6-01: eshf=${eshf?.toFixed(3) ?? 'n/a'}, ` +
    `requiredADP=${requiredADP?.toFixed(1) ?? 'n/a'}°F, ` +
    `adpF=${adpF.toFixed(1)}°F, adpGap=${adpGap?.toFixed(1) ?? 'n/a'}, ` +
    `adpSufficient=${adpSufficient}`
  );

  if (eshfType === 'invalid_input') {
    _err(
      `STEP6-01: ADP check could not run — ${eshfNote} ` +
      `Reported as 'no_solution' (fail-safe), not 'not_applicable'.`
    );
  }
  if (preCheckFailed) {
    _warn(
      `STEP6-01 PRE-CHECK: grADP_sat=${grADP_sat.toFixed(1)} > grIn=${peakCalcs.grIn?.toFixed(1)} gr/lb ` +
      `— ADP=${adpF.toFixed(1)}°F cannot dehumidify (supply air wetter than room).`
    );
  }
  if (adpGap !== null && Number.isNaN(adpGap)) {
    _err(`STEP6-01: selected ADP (${adpF}) is not a number — adpGap cannot be computed.`);
  }

  // ── STEP6-02 warnings ────────────────────────────────────────────────────
  if (adpSufficient === 'insufficient') {
    _warn(
      requiredADP !== null
        ? `STEP6-02: adpSufficient=INSUFFICIENT — required ADP=${requiredADP.toFixed(1)}°F ` +
          `but selected ADP=${adpF.toFixed(1)}°F. Coil cannot dehumidify to room setpoint.`
        : `STEP6-02: adpSufficient=INSUFFICIENT — selected ADP=${adpF.toFixed(1)}°F is warmer than ` +
          `the room dew point (grADP_sat > grIn). Coil cannot dehumidify to room setpoint.`
    );
  }
  if (adpSufficient === 'no_solution' && eshfType !== 'invalid_input') {
    _err(`STEP6-02: adpSufficient=NO_SOLUTION — ${eshfNote}`);
  }
  if (adpSufficient === 'marginal') {
    _warn(`STEP6-02: adpSufficient=MARGINAL — adpGap=${adpGap?.toFixed(1)}°F (≤3°F). Coil is borderline.`);
  }

  return { grADP_sat, eshf, requiredADP, eshfType, eshfNote, adpGap, adpSufficient };
}