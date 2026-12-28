/**
 * psychro.ts
 * Psychrometric utilities.
 * Reference: ASHRAE Handbook — Fundamentals (2021), Chapter 1
 *
 * ── CHANGELOG v2.5 ────────────────────────────────────────────────────────────
 *
 *   CORRECTION — the v2.4 METHOD NOTE on calculateAdpFromLoads ("assumes the air
 *     entering the coil is room air; with OA mixing the ADP comes out ≈ 1°F too
 *     warm") was misleading. The formula is the standard dehumidified-air relation
 *         ERSH = Cs × CFM × (1 − BF) × (T_room − T_ADP),   ERSH = RSH + BF × OA_sensible
 *     and is EXACT for a mixed-air coil when peakErsh is the EFFECTIVE room sensible
 *     heat (checked: room 75°F, OA 95°F, 600 of 3000 CFM OA, BF 0.1, ADP 50°F gives
 *     ERSH 72,900 BTU/hr, which returns 50.0°F). It runs ≈ BF × (T_mixed − T_room)
 *     warm only if the caller passes plain room sensible heat (0.4°F in that
 *     example). Which one is passed is a call-site question.
 *   ADD calculateAdpFromLoadsDetailed — same numbers as calculateAdpFromLoads plus
 *     a status ('ok' | 'clamped_low' | 'clamped_high' | 'default_invalid_input' |
 *     'default_no_load'), the unclamped ADP and a note, so a caller can tell a
 *     calculated ADP from a clamped or defaulted one. calculateAdpFromLoads is now
 *     a wrapper with identical return values.
 *
 * ── CHANGELOG v2.4 ────────────────────────────────────────────────────────────
 *
 *   Measured (v2.4) against psychrolib (ASHRAE HOF formulations) and CoolProp
 *   (IAPWS-95 real-gas humid air) over 330 states, 14–110°F, 1–95%RH, 0–5280 ft:
 *     humidity ratio ≤ 0.0004% vs psychrolib / ≤ 0.55% vs CoolProp (the enhancement
 *     factor ASHRAE's simplified form omits); dew/frost point ≤ 0.05°F (the 0.1°F
 *     rounding); wet bulb ≤ 0.07°F; enthalpy ≤ 0.0003 BTU/lb; specific volume
 *     ≤ 0.0002 ft³/lb. Hyland-Wexler agrees with Murphy-Koop over ice (≤ 0.044%)
 *     and IAPWS-95 over liquid (≤ 0.022%). The core psychrometrics were correct;
 *     the defects fixed below are in classification logic and edge cases.
 *
 *   FIX-ADP-01 [CRITICAL] calculateRequiredADP returned 'sensible_only' ("any
 *     standard CHW coil works") for rooms whose required coil temperature is
 *     BELOW FREEZING or does not exist — i.e. the highest-risk, driest, most
 *     latent-heavy rooms. It also returned 'no_solution' for nearly-sensible
 *     rooms (ESHF ≈ 0.96–0.995) whose solution lies within 0.5°F of the room
 *     dew point. Cause: one sign-change test on [32°F, dewpoint−0.5°F] for a
 *     NON-MONOTONIC function, with the two branches labelled backwards.
 *     Measured on a 52-case grid: 33 of 52 misclassified (29 false all-clears,
 *     4 false alarms). Now scans downward from the room dew point.
 *   FIX-ADP-02 calculateRequiredADP: NaN input returned 'sensible_only' (false
 *     all-clear). Now 'invalid_input', as are roomGr ≤ 0 and roomGr ≥ saturation.
 *   FIX-DP-01  calculateDewPoint: NaN input returned 0°F — the same phantom value
 *     BUG-TIER1-01 removed for rh ≤ 0. Now null.
 *   FIX-WB-01  calculateWetBulb: ASHRAE 2021 coefficients (2.326 / 1.86, were
 *     2.381 / 1.805) and the ice-bulb equation below 0°C (error was +0.5°F mean,
 *     +1.0°F max for wb < 32°F). No effect above 32°F (≤ 0.07°F, rounding).
 *   FIX-DOC-01 Dry-end reference values in the calculateDewPoint header were
 *     wrong. 1%RH @ 70°F → −35.1°F is the dew point over SUPERCOOLED LIQUID
 *     (Magnus-like); this code uses ICE below 0°C (ASHRAE frost point): −29.1°F.
 *     Same air, 6°F apart. A "−40°C dew point" is 12.85 Pa of vapour if it is a
 *     frost point but 19.05 Pa (+48%) if it is a dew point over supercooled water —
 *     state which convention a specification means.
 *   CHG-LOG-01 PSYCH_LOG default is now false and the altitude log moved under
 *     PSYCH_VERBOSE. Previously every psychro call at elevation > 0 wrote a
 *     console line (1000 × calculateGrains at 5280 ft = 1000 lines; one
 *     calculateRequiredADP call = 8).
 *   CHG-CONST-01 ε = 0.621945 (HOF 2021 Eq.20), was 0.62198 (−0.0056% on W).
 *
 *   NOT CHANGED (staged — needs the callers): silent-zero fallbacks in
 *   calculateGrains / grainsFromDewPoint / calculateEnthalpy /
 *   calculateSpecificVolume / calculateRH / calculateAdpFromLoads, RH clamping
 *   to [0,100], elevation NaN→0 and negative→0, 0.1°F rounding inside core
 *   functions, calculateAdpFromLoads' silent clamps and default fallbacks (see v2.5).
 *
 * ── CHANGELOG v2.3 ────────────────────────────────────────────────────────────
 *
 *   calculateRequiredADP added — ESHF line intersection with saturation curve.
 *
 *     Finds the coil surface temperature the room thermodynamically demands to
 *     control BOTH temperature AND humidity simultaneously.
 *     ASHRAE HOF 2021 Ch.18 — ESHF line method.
 *
 *     Three outcomes:
 *       'found'         → requiredADP is the minimum coil duty (°F). Compare
 *                         with plantADP to detect humidity control risk.
 *       'sensible_only' → Required ADP < 32°F or ESHF ≥ 99.5% or room dew
 *                         point ≤ 32°F. Any standard CHW coil works.
 *       'no_solution'   → ESHF line does not intersect saturation curve.
 *                         Supplemental dehumidification required.
 *
 *     Upper bisection bound = room dew point (not roomDB). Above the room
 *     dew point, satGr(adp) > roomGr — the coil would add moisture, not
 *     remove it. Non-physical upper bound was causing false 'no_solution'
 *     outcomes in testing.
 *
 * ── CHANGELOG v2.2 ────────────────────────────────────────────────────────────
 *
 *   BUG-TIER1-01 FIX — calculateDewPoint returns null for rh ≤ 0.
 *
 *     The previous guard combined two semantically different cases:
 *       if (isNaN(dbFNum) || isNaN(rhNum) || rhNum <= 0) return 0;
 *
 *     Non-numeric input → return 0 is correct (no dew point possible).
 *     rh = 0 (perfectly dry air) → dew point is physically undefined (−∞),
 *     must return null so callers can handle it explicitly.
 *
 *     With return 0, callers checking `if (dp === null)` never triggered, and
 *     0°F (−17.8°C) propagated as a valid frost point. At 70°F DB, a 0°F
 *     frost point implies ~3%RH — a phantom humidity ratio that corrupted
 *     humidification loads in solid-state battery rooms and vacuum process
 *     environments where the engineer sets RH = 0 as a dry reference.
 *
 *     Fix: separate the two guards.
 *       isNaN(input) → return 0   (no dew point possible)
 *       rhNum ≤ 0    → return null (dew point physically undefined)
 *
 * ── CHANGELOG v2.1 ────────────────────────────────────────────────────────────
 *
 *   MEDIUM-02 FIX — calculateDewPoint returns null instead of −148 sentinel.
 *
 * ── CHANGELOG v2.0 ────────────────────────────────────────────────────────────
 *
 *   BUG-PSYCH-01 [CRITICAL] — Magnus formula replaced with ASHRAE Hyland-Wexler.
 *   BUG-PSYCH-02 — calculateDewPoint bisection on Hyland-Wexler curve.
 *
 * ── PUBLIC API ─────────────────────────────────────────────────────────────────
 *
 *   altitudeCorrectionFactor(elevFt)             → Cf scalar (dimensionless)
 *   sitePressure(elevFt)                         → hPa
 *   sensibleFactor(elevFt)                       → BTU/hr per CFM per °F
 *   latentFactor(elevFt)                         → BTU/hr per CFM per gr/lb
 *   latentFactorLb(elevFt)                       → BTU/hr per CFM per lb/lb
 *   calculateGrains(dbF, rh, elevFt)             → gr/lb
 *   calculateRH(dbF, grains, elevFt)             → % (0–100)
 *   calculateDewPoint(dbF, rh)                   → °F | null
 *   grainsFromDewPoint(dpF, elevFt)              → gr/lb
 *   calculateEnthalpy(dbF, grains)               → BTU/lb dry air
 *   calculateWetBulb(dbF, rh, elevFt)            → °F
 *   calculateSpecificVolume(dbF, grains, elevFt) → ft³/lb dry air
 *   calculateAdpFromLoads(dbInF, peakErsh, supplyAir, bf, elevFt?) → °F ADP
 *     ⚠️  Cooling-coil systems ONLY — do not use for desiccant dry rooms.
 *   calculateAdpFromLoadsDetailed(...) → { adp, status, rawADP, note }  (v2.5)
 *   calculateRequiredADP(roomDB, roomGr, totalSensible, totalLatent, elevFt?)
 *     → { type, requiredADP, eshf, note }
 *     type: 'found' | 'sensible_only' | 'no_solution' | 'invalid_input'
 *     ⚠️  Cooling-coil systems ONLY — not applicable for desiccant dry rooms.
 */

import ASHRAE from '../constants/ashrae';

// ─── Audit logging ────────────────────────────────────────────────────────────
//
// Both flags default to FALSE. Turn on locally to trace a specific problem;
// never ship PSYCH_LOG = true (v2.4: it flooded the console and cost time in
// hot paths — see CHG-LOG-01).
//
// PSYCH_LOG     – trace for low-frequency functions: calculateDewPoint,
//                 grainsFromDewPoint, calculateAdpFromLoads, calculateRequiredADP.
//
// PSYCH_VERBOSE – high-frequency functions: calculateGrains, calculateRH,
//                 calculateEnthalpy, calculateWetBulb, calculateSpecificVolume,
//                 and altitudeCorrectionFactor (it is called by every one of them
//                 via sitePressure, so it is high-frequency too).
//                 psychroStatePoints.ts computes 71 state points per RDS row.
//
// Warnings for non-physical or invalid input are NOT gated: they always print.
const PSYCH_LOG     = false;
const PSYCH_VERBOSE = false;
const TAG = '[psychro]';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface RequiredAdpResult {
  type: 'found' | 'sensible_only' | 'no_solution' | 'invalid_input';
  requiredADP: number | null;
  eshf: number;
  note: string;
}
/**
 * ε = M_water / M_dry-air = 0.621945 (ASHRAE HOF 2021 Ch.1, Eq.20).
 * v2.4: was 0.62198 (an older edition's value) in six places.
 */
const EPSILON = 0.621945;

// ─────────────────────────────────────────────────────────────────────────────
// ASHRAE Hyland-Wexler saturation pressure constants
// Source: ASHRAE Fundamentals 2021, Chapter 1, Equations 3 & 5
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Ice surface (T < 273.15 K)
 * ASHRAE HOF 2021 Ch.1, Eq.3
 * Valid: 173.15 K (−100°C) to 273.15 K (0°C)
 */
const HW_ICE = {
  C1: -5.6745359e3,
  C2: 6.3925247e0,
  C3: -9.6778430e-3,
  C4: 6.2215701e-7,
  C5: 2.0747825e-9,
  C6: -9.4840240e-13,
  C7: 4.1635019e0,
};

/**
 * Liquid water surface (T ≥ 273.15 K)
 * ASHRAE HOF 2021 Ch.1, Eq.5
 * Valid: 273.15 K (0°C) to 473.15 K (200°C)
 */
const HW_LIQ = {
  C8: -5.8002206e3,
  C9: 1.3914993e0,
  C10: -4.8640239e-2,
  C11: 4.1764768e-5,
  C12: -1.4452093e-8,
  C13: 6.5459673e0,
};

// ─────────────────────────────────────────────────────────────────────────────
// Internal helpers (not exported)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * saturationPressure(dbC) → hPa
 *
 * ⚠️  INTERNAL — NOT exported. Other modules must not import this directly.
 *
 * Selects the correct Hyland-Wexler branch automatically:
 *   T < 0°C  → ice surface (Eq.3) — frost point conditions
 *   T ≥ 0°C  → liquid surface (Eq.5) — dew point conditions
 *
 * NOT logged here — called ~10× per calculateGrains call.
 * Verify its output indirectly via the Es values in calculateGrains logs.
 *
 * @param {number} dbC - temperature (°C), valid −100 to +200
 * @returns {number} saturation vapour pressure (hPa)
 */
const saturationPressure = (dbC: number): number => {
  const T = dbC + 273.15;
  let lnPws;

  if (T < 273.15) {
    const { C1, C2, C3, C4, C5, C6, C7 } = HW_ICE;
    const T2 = T * T;
    const T3 = T2 * T;
    const T4 = T3 * T;
    lnPws = C1 / T + C2 + C3 * T + C4 * T2 + C5 * T3 + C6 * T4 + C7 * Math.log(T);
  } else {
    const { C8, C9, C10, C11, C12, C13 } = HW_LIQ;
    const T2 = T * T;
    const T3 = T2 * T;
    lnPws = C8 / T + C9 + C10 * T + C11 * T2 + C12 * T3 + C13 * Math.log(T);
  }

  return Math.exp(lnPws) / 100; // Pa → hPa
};

/**
 * saturatedW(tC, Patm) → kg/kg
 * Used internally by the wet-bulb bisection (calculateWetBulb).
 */
const saturatedW = (tC: number, Patm: number): number => {
  const Es = saturationPressure(tC);
  if (Patm <= Es) return 1;
  return (EPSILON * Es) / (Patm - Es);
};

// ─────────────────────────────────────────────────────────────────────────────
// Altitude & psychrometric correction factors
// ─────────────────────────────────────────────────────────────────────────────

/**
 * altitudeCorrectionFactor(elevFt)
 *
 * Pressure ratio: Patm_site / Patm_sea-level.
 * ASHRAE HOF 2021 Ch.1:  Cf = (1 − 6.8754×10⁻⁶ × elev_ft)^5.2559
 *
 * @param {number} elevFt - site elevation (ft, ≥ 0)
 * @returns {number} Cf — dimensionless, (0, 1]
 */
export const altitudeCorrectionFactor = (elevFt: number | string = 0): number => {
  const elev = Math.max(0, parseFloat(String(elevFt)) || 0);
  if (elev === 0) return 1;
  const cf = Math.pow(1 - 6.8754e-6 * elev, 5.2559);
  PSYCH_VERBOSE && console.log(
    `${TAG} altitudeCorrectionFactor: elev=${elev}ft` +
    ` → Patm=${(1013.25 * cf).toFixed(2)}hPa Cf=${cf.toFixed(6)}`
  );
  return cf;
};

/**
 * sitePressure(elevFt) → hPa
 */
export const sitePressure = (elevFt: number | string = 0): number =>
  1013.25 * altitudeCorrectionFactor(elevFt);

/**
 * sensibleFactor(elevFt)
 * Qs [BTU/hr] = sensibleFactor(elev) × CFM × ΔT°F
 * Sea-level basis: 1.08 (ASHRAE HOF 2021, Ch.28)
 */
export const sensibleFactor = (elevFt: number | string = 0): number =>
  ASHRAE.SENSIBLE_FACTOR_SEA_LEVEL * altitudeCorrectionFactor(elevFt);

/**
 * latentFactor(elevFt)
 * Ql [BTU/hr] = latentFactor(elev) × CFM × Δgr/lb
 * Sea-level basis: 0.68
 */
export const latentFactor = (elevFt: number | string = 0): number =>
  ASHRAE.LATENT_FACTOR_SEA_LEVEL * altitudeCorrectionFactor(elevFt);

/**
 * latentFactorLb(elevFt)
 * Ql [BTU/hr] = latentFactorLb(elev) × CFM × Δlb/lb
 * Sea-level basis: 4775 = 60 min/hr × 0.075 lb/ft³ (standard air) × 1061 BTU/lb.
 * (0.68 gr-basis factor = 4775 / 7000 = 0.682.)
 */
export const latentFactorLb = (elevFt: number | string = 0): number =>
  ASHRAE.LATENT_FACTOR_LB * altitudeCorrectionFactor(elevFt);

// ─────────────────────────────────────────────────────────────────────────────
// Public psychrometric functions
// ─────────────────────────────────────────────────────────────────────────────

/**
 * calculateGrains(dbF, rh, elevFt?)
 *
 * Humidity ratio in gr/lb dry air.
 * W = 0.621945 × E / (Patm − E)   where E = (rh/100) × Es
 * ASHRAE HOF 2021 Ch.1, Eq.20 (SI) adapted to IP with site pressure correction.
 *
 * @param {number} dbF    - dry-bulb temperature (°F)
 * @param {number} rh     - relative humidity (%)
 * @param {number} elevFt - site elevation (ft)
 * @returns {number} humidity ratio (gr/lb), clamped [0, 500]
 */
export const calculateGrains = (
  dbF: number | string,
  rh: number | string,
  elevFt: number | string = 0
): number => {
  const dbFNum = parseFloat(String(dbF));
  const rhNum = parseFloat(String(rh));
  if (isNaN(dbFNum) || isNaN(rhNum)) {
    PSYCH_VERBOSE && console.warn(
      `${TAG} calculateGrains: NaN input — db=${dbF} rh=${rh} → 0`
    );
    return 0;
  }

  const rhClamped = Math.min(100, Math.max(0, rhNum));
  const dbC = ((dbFNum - 32) * 5) / 9;
  const Es = saturationPressure(dbC);
  const E = (rhClamped / 100) * Es;
  const Patm = sitePressure(elevFt);

  if (Patm <= E) {
    // Non-physical: partial pressure exceeds atmospheric. Likely bad inputs.
    console.warn(
      `${TAG} calculateGrains: ⚠ Patm(${Patm.toFixed(2)}hPa) ≤ E(${E.toFixed(2)}hPa)` +
      ` at DB=${dbF}°F RH=${rh}% — returning 0`
    );
    return 0;
  }

  const W_kg = (EPSILON * E) / (Patm - E);
  const grains = W_kg * ASHRAE.GR_PER_LB;

  if (isNaN(grains) || grains < 0) {
    console.warn(
      `${TAG} calculateGrains: ⚠ NaN/negative result` +
      ` W_kg=${W_kg} at DB=${dbF}°F RH=${rh}% → 0`
    );
    return 0;
  }

  if (grains > 500) {
    console.warn(
      `calculateGrains: result ${grains.toFixed(1)} gr/lb exceeds physical bounds ` +
      `(DB=${dbF}°F, RH=${rh}%). Check inputs.`
    );
    return 500;
  }

  PSYCH_VERBOSE && console.log(
    `${TAG} calculateGrains: DB=${dbF}°F RH=${rh}% elev=${elevFt}ft` +
    ` → dbC=${dbC.toFixed(2)}°C Es=${Es.toFixed(4)}hPa E=${E.toFixed(4)}hPa` +
    ` Patm=${Patm.toFixed(2)}hPa W=${W_kg.toFixed(6)}kg/kg` +
    ` → ${grains.toFixed(3)}gr/lb`
  );

  return grains;
};

/**
 * calculateRH(dbF, grains, elevFt?)
 *
 * Reverse of calculateGrains — computes relative humidity (%) from
 * dry-bulb temperature and humidity ratio.
 *
 * @param {number} dbF    - dry-bulb temperature (°F)
 * @param {number} grains - humidity ratio (gr/lb dry air)
 * @param {number} elevFt - site elevation (ft)
 * @returns {number} relative humidity (%), clamped [0, 100]; 0 on invalid input
 */
export const calculateRH = (
  dbF: number | string,
  grains: number | string,
  elevFt: number | string = 0
): number => {
  const dbFNum = parseFloat(String(dbF));
  const grNum = parseFloat(String(grains));
  if (isNaN(dbFNum) || isNaN(grNum) || grNum < 0) {
    PSYCH_VERBOSE && console.warn(
      `${TAG} calculateRH: invalid input db=${dbF} gr=${grains} → 0`
    );
    return 0;
  }

  const dbC = ((dbFNum - 32) * 5) / 9;
  const Es = saturationPressure(dbC);
  if (Es <= 0) return 0;

  const Patm = sitePressure(elevFt);
  const W = grNum / ASHRAE.GR_PER_LB;
  const E = (W * Patm) / (EPSILON + W);
  const rh = (E / Es) * 100;
  const result = isNaN(rh) ? 0 : Math.min(100, Math.max(0, rh));

  PSYCH_VERBOSE && console.log(
    `${TAG} calculateRH: DB=${dbF}°F gr=${grains}gr/lb elev=${elevFt}ft` +
    ` → dbC=${dbC.toFixed(2)}°C Es=${Es.toFixed(4)}hPa W=${W.toFixed(6)}kg/kg` +
    ` E=${E.toFixed(4)}hPa → ${result.toFixed(2)}%RH`
  );

  return result;
};

/**
 * calculateDewPoint(dbF, rh)
 *
 * Dew/frost point by bisection on ASHRAE Hyland-Wexler saturation pressure.
 * Results below 32°F are frost points (ice deposition conditions) — do NOT
 * clamp to 32°F. Label as "Dew/Frost Point" in UI.
 *
 * ⚠️  CALLERS MUST CHECK FOR NULL:
 *   const dp = calculateDewPoint(db, rh);
 *   if (dp === null) {
 *     // rh ≤ 0 (dew point undefined) OR frost point below −100°C.
 *     // For sub-ppm / solid-state battery: use specialist desiccant tool.
 *   }
 *
 * Returns null for:
 *   • non-numeric input (v2.4; was 0)
 *   • rh ≤ 0  — dew point is physically undefined for perfectly dry air
 *   • frost point below −100°C — outside H-W equation range
 *
 * CONVENTION — below 0°C this is the FROST point (saturation over ICE), as in
 * ASHRAE psychrometric tables and chilled-mirror hygrometers. The dew point over
 * supercooled liquid is colder: at 1%RH/70°F it is −35.2°F vs −29.1°F frost
 * point. A "−40°C dew point" is 12.85 Pa of vapour as a frost point but 19.05 Pa
 * (+48%) as a dew point over supercooled water — make sure a specification is
 * read the same way.
 *
 * Reference values (v2.4, verified vs psychrolib; the pre-2.4 list was wrong):
 *   1.0%RH @ 70°F  →  −29.1°F (−33.9°C) frost point
 *   2.0%RH @ 72°F  →  −16.0°F (−26.7°C) frost point
 *   5.0%RH @ 72°F  →    0.9°F (−17.3°C) frost point
 *   35%RH  @ 70°F  →   41.1°F  ( 5.1°C) dew point
 *   50%RH  @ 75°F  →   55.1°F  (12.8°C) dew point
 *
 * @param {number} dbF - dry-bulb temperature (°F)
 * @param {number} rh  - relative humidity (%)
 * @returns {number|null} dew/frost point (°F) or null
 */
export const calculateDewPoint = (
  dbF: number | string,
  rh: number | string
): number | null => {
  const dbFNum = parseFloat(String(dbF));
  const rhNum = parseFloat(String(rh));

  if (isNaN(dbFNum) || isNaN(rhNum)) {
    // v2.4: was `return 0` — a phantom 0°F dew point (see BUG-TIER1-01).
    console.warn(
      `${TAG} calculateDewPoint: non-numeric input db=${dbF} rh=${rh} → null`
    );
    return null;
  }
  if (rhNum <= 0) {
    PSYCH_LOG && console.log(
      `${TAG} calculateDewPoint: RH=${rh}% ≤ 0 — dew point undefined → null`
    );
    return null;
  }

  const rhClamped = Math.min(100, Math.max(0.001, rhNum));

  if (rhClamped >= 100) {
    PSYCH_LOG && console.log(
      `${TAG} calculateDewPoint: RH=100% → DP=DB=${dbFNum}°F (saturated)`
    );
    return Math.round(dbFNum * 10) / 10;
  }

  const dbC = ((dbFNum - 32) * 5) / 9;
  const Es = saturationPressure(dbC);
  const Epw = (rhClamped / 100) * Es;

  let lo = -100;
  let hi = dbC;

  if (saturationPressure(lo) > Epw) {
    console.warn(
      `calculateDewPoint: RH=${rh}% at DB=${dbF}°F yields frost point below −100°C. ` +
      `Returning null — outside Hyland-Wexler range. ` +
      `For solid-state battery / sub-ppm moisture, use a specialist desiccant tool.`
    );
    return null;
  }

  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (saturationPressure(mid) < Epw) {
      lo = mid;
    } else {
      hi = mid;
    }
    if (hi - lo < 0.001) break;
  }

  const dpC = (lo + hi) / 2;
  const dpF = dpC * (9 / 5) + 32;
  const result = isNaN(dpF) ? 0 : Math.round(dpF * 10) / 10;

  PSYCH_LOG && console.log(
    `${TAG} calculateDewPoint: DB=${dbF}°F RH=${rh}%` +
    ` → dbC=${dbC.toFixed(2)}°C Es=${Es.toFixed(4)}hPa Epw=${Epw.toFixed(4)}hPa` +
    ` → dpC=${dpC.toFixed(3)}°C → DP=${result}°F` +
    `${result < 32 ? ' (FROST POINT — ice surface)' : ''}`
  );

  return result;
};

/**
 * grainsFromDewPoint(dpF, elevFt?)
 *
 * Humidity ratio from dew/frost point temperature.
 * Primary function for dew-point-controlled spaces (semiconductor fabs,
 * battery dry rooms, pharma filling suites).
 *
 * @param {number} dpF    - dew/frost point temperature (°F) — may be below 32°F
 * @param {number} elevFt - site elevation (ft)
 * @returns {number} humidity ratio (gr/lb); 0 on invalid input
 */
export const grainsFromDewPoint = (
  dpF: number | string,
  elevFt: number | string = 0
): number => {
  const dpFNum = parseFloat(String(dpF));
  if (isNaN(dpFNum)) {
    PSYCH_LOG && console.warn(
      `${TAG} grainsFromDewPoint: NaN input dpF=${dpF} → 0`
    );
    return 0;
  }

  const dpC = ((dpFNum - 32) * 5) / 9;
  const Edp = saturationPressure(dpC);
  const Patm = sitePressure(elevFt);

  if (Patm <= Edp) {
    console.warn(
      `${TAG} grainsFromDewPoint: ⚠ Patm(${Patm.toFixed(2)}hPa) ≤ Edp(${Edp.toFixed(2)}hPa)` +
      ` at DP=${dpF}°F — returning 0`
    );
    return 0;
  }

  const W_kg = (EPSILON * Edp) / (Patm - Edp);
  const gr = W_kg * ASHRAE.GR_PER_LB;
  const result = isNaN(gr) || gr < 0 ? 0 : gr;

  PSYCH_LOG && console.log(
    `${TAG} grainsFromDewPoint: DP=${dpF}°F elev=${elevFt}ft` +
    ` → dpC=${dpC.toFixed(2)}°C Edp=${Edp.toFixed(4)}hPa Patm=${Patm.toFixed(2)}hPa` +
    ` W=${W_kg.toFixed(6)}kg/kg → ${result.toFixed(3)}gr/lb`
  );

  return result;
};

/**
 * calculateEnthalpy(dbF, grains)
 *
 * Specific enthalpy of moist air (BTU/lb dry air).
 * ASHRAE HOF 2021 Ch.1, Eq.30 (IP):
 *   h = 0.240·t + W·(hfg₀ + 0.444·t)
 *   where 1061 BTU/lb is the ASHRAE IP constant: vapour enthalpy referenced to 0°F
 *   (h_g at 32°F = 1075.4, minus 0.444 × 32). It is NOT the latent heat at 32°F.
 *
 * @param {number} dbF    - dry-bulb temperature (°F)
 * @param {number} grains - humidity ratio (gr/lb)
 * @returns {number} specific enthalpy (BTU/lb dry air)
 */
export const calculateEnthalpy = (
  dbF: number | string,
  grains: number | string
): number => {
  const t = parseFloat(String(dbF)) || 0;
  const W = (parseFloat(String(grains)) || 0) / ASHRAE.GR_PER_LB;
  const h = 0.240 * t + W * (ASHRAE.LATENT_HFG_BTU_LB + 0.444 * t);
  const result = isNaN(h) ? 0 : h;

  PSYCH_VERBOSE && console.log(
    `${TAG} calculateEnthalpy: DB=${dbF}°F gr=${grains}gr/lb` +
    ` → W=${W.toFixed(6)}lb/lb sensible=${(0.240 * t).toFixed(3)} latent=${(W * (ASHRAE.LATENT_HFG_BTU_LB + 0.444 * t)).toFixed(3)}` +
    ` → h=${result.toFixed(4)}BTU/lb`
  );

  return result;
};

/**
 * calculateWetBulb(dbF, rh, elevFt?)
 *
 * Thermodynamic wet-bulb temperature by bisection on the ASHRAE HOF 2021 Ch.1
 * wet-bulb relations (SI: °C, kJ/kg, kg/kg):
 *
 *   water-covered bulb (wb ≥ 0°C):
 *     (2501 − 2.326·wb)·Ws(wb) − 1.006·(db − wb) − W·(2501 + 1.86·db − 4.186·wb) = 0
 *   ice-covered bulb (wb < 0°C):
 *     (2830 − 0.24·wb)·Ws(wb) − 1.006·(db − wb) − W·(2830 + 1.86·db − 2.1·wb) = 0
 *
 * Ws(wb) = saturation humidity ratio at wb and site pressure (ice surface below
 * 0°C). The water form is solved first; if its root would lie below 0°C the ice
 * form is solved instead.
 *
 * v2.4: coefficients were 2.381 / 1.805 and the water form was used below 0°C
 * (up to +1°F error for wb < 32°F, e.g. 35°F DB / 1%RH).
 *
 * Accuracy: ±0.001°C solver tolerance; result rounded to 0.1°F.
 *
 * @param {number} dbF    - dry-bulb temperature (°F)
 * @param {number} rh     - relative humidity (%)
 * @param {number} elevFt - site elevation (ft)
 * @returns {number} wet-bulb temperature (°F), rounded to 0.1°F
 */
export const calculateWetBulb = (
  dbF: number | string,
  rh: number | string,
  elevFt: number | string = 0
): number => {
  const dbFNum = parseFloat(String(dbF));
  const rhNum = parseFloat(String(rh));
  if (isNaN(dbFNum) || isNaN(rhNum)) {
    PSYCH_VERBOSE && console.warn(
      `${TAG} calculateWetBulb: NaN input db=${dbF} rh=${rh} → ${dbFNum || 0}`
    );
    return dbFNum || 0;
  }

  const rhClamped = Math.min(100, Math.max(0, rhNum));
  if (rhClamped >= 100) {
    PSYCH_VERBOSE && console.log(
      `${TAG} calculateWetBulb: RH=100% → WB=DB=${dbFNum.toFixed(1)}°F`
    );
    return Math.round(dbFNum * 10) / 10;
  }

  const db = ((dbFNum - 32) * 5) / 9;
  const Patm = sitePressure(elevFt);

  const Es = saturationPressure(db);
  const E = (rhClamped / 100) * Es;
  if (Patm <= E) return Math.round(dbFNum * 10) / 10;
  const W = (EPSILON * E) / (Patm - E);

  const fWater = (wb: number): number =>
    (2501 - 2.326 * wb) * saturatedW(wb, Patm) -
    1.006 * (db - wb) -
    W * (2501 + 1.86 * db - 4.186 * wb);

  const fIce = (wb: number): number =>
    (2830 - 0.24 * wb) * saturatedW(wb, Patm) -
    1.006 * (db - wb) -
    W * (2830 + 1.86 * db - 2.1 * wb);

  // f is increasing in wb with f(lo) < 0 < f(hi): plain bisection.
  const bisect = (f: (t: number) => number, lo: number, hi: number): number => {
    for (let i = 0; i < 60; i++) {
      const mid = (lo + hi) / 2;
      if (f(mid) * f(lo) <= 0) hi = mid;
      else lo = mid;
      if (hi - lo < 0.001) break;
    }
    return (lo + hi) / 2;
  };

  let wbC: number | null = null;
  if (db > 0 && fWater(0) <= 0 && fWater(db) >= 0) {
    wbC = bisect(fWater, 0, db);
  } else {
    const hiIce = Math.min(db, 0);
    const loIce = -60;
    if (fIce(loIce) <= 0 && fIce(hiIce) >= 0) wbC = bisect(fIce, loIce, hiIce);
  }

  if (wbC === null) {
    console.warn(
      `${TAG} calculateWetBulb: ⚠ no wet-bulb root bracketed at DB=${dbF}°F RH=${rh}%` +
      ` elev=${elevFt}ft — returning DB`
    );
    return Math.round(dbFNum * 10) / 10;
  }

  const wbF = wbC * (9 / 5) + 32;
  const result = isNaN(wbF) ? dbFNum : Math.round(wbF * 10) / 10;

  PSYCH_VERBOSE && console.log(
    `${TAG} calculateWetBulb: DB=${dbF}°F RH=${rh}% elev=${elevFt}ft` +
    ` → db=${db.toFixed(2)}°C W=${W.toFixed(6)}kg/kg` +
    ` → wbC=${wbC.toFixed(3)}°C → WB=${result}°F (ΔDB-WB=${(dbFNum - result).toFixed(1)}°F)`
  );

  return result;
};

/**
 * calculateSpecificVolume(dbF, grains, elevFt?)
 *
 * Specific volume of moist air (ft³/lb dry air).
 * ASHRAE HOF 2021 Ch.1, Eq.28 (IP):
 *   v = 0.370486 × T_R / Patm_psia × (1 + 1.607858·W)
 *   T_R = dbF + 459.67 (Rankine);  1 hPa = 0.014504 psi
 *
 * @param {number} dbF    - dry-bulb temperature (°F)
 * @param {number} grains - humidity ratio (gr/lb)
 * @param {number} elevFt - site elevation (ft)
 * @returns {number} specific volume (ft³/lb dry air)
 */
export const calculateSpecificVolume = (
  dbF: number | string,
  grains: number | string,
  elevFt: number | string = 0
): number => {
  const T = (parseFloat(String(dbF)) || 0) + 459.67;
  const W = (parseFloat(String(grains)) || 0) / ASHRAE.GR_PER_LB;
  const Patm_psia = sitePressure(elevFt) * 0.014504;
  if (Patm_psia <= 0) return 0;

  const v = 0.370486 * (T / Patm_psia) * (1 + 1.607858 * W);
  const result = isNaN(v) ? 0 : v;

  PSYCH_VERBOSE && console.log(
    `${TAG} calculateSpecificVolume: DB=${dbF}°F gr=${grains}gr/lb elev=${elevFt}ft` +
    ` → T_R=${T.toFixed(2)}°R W=${W.toFixed(6)}lb/lb Patm=${Patm_psia.toFixed(4)}psia` +
    ` → v=${result.toFixed(4)}ft³/lb`
  );

  return result;
};

// ─────────────────────────────────────────────────────────────────────────────
// ADP back-calculation
// ─────────────────────────────────────────────────────────────────────────────

/** How calculateAdpFromLoadsDetailed arrived at its ADP. */
export type AdpFromLoadsStatus =
  | 'ok'                    // calculated, inside [35°F, dbIn − 2°F]
  | 'clamped_low'           // raw ADP < 35°F: the load needs a colder coil than chilled water can give
  | 'clamped_high'          // raw ADP > dbIn − 2°F: near-zero load
  | 'default_invalid_input' // non-numeric input → ASHRAE.DEFAULT_ADP (NOT derived from the loads)
  | 'default_no_load';      // zero / negative load or airflow → ASHRAE.DEFAULT_ADP

export interface AdpFromLoadsResult {
  /** Same value calculateAdpFromLoads returns (°F, rounded to 0.1). */
  adp: number;
  status: AdpFromLoadsStatus;
  /** Unclamped, unrounded back-calculated ADP (°F); null when no calculation was possible. */
  rawADP: number | null;
  /** Human-readable explanation; empty when status is 'ok'. */
  note: string;
}

/**
 * calculateAdpFromLoadsDetailed — calculateAdpFromLoads plus the reason (v2.5).
 * Identical numbers; see calculateAdpFromLoads for the method and its limits.
 */
export const calculateAdpFromLoadsDetailed = (
  dbInF: number | string,
  peakErsh: number | string,
  supplyAir: number | string,
  bf: number | string,
  elevFt: number | string = 0
): AdpFromLoadsResult => {
  const dbNum = parseFloat(String(dbInF));
  const ersh = parseFloat(String(peakErsh));
  const cfm = parseFloat(String(supplyAir));
  const bfNum = parseFloat(String(bf));

  const fallback = (status: AdpFromLoadsStatus, why: string): AdpFromLoadsResult => {
    const note =
      `${why} — ASHRAE.DEFAULT_ADP ${ASHRAE.DEFAULT_ADP}°F is used and is NOT derived from this room's loads`;
    PSYCH_LOG && console.warn(`${TAG} calculateAdpFromLoads: ${note}`);
    return { adp: ASHRAE.DEFAULT_ADP, status, rawADP: null, note };
  };

  if (isNaN(dbNum) || isNaN(ersh) || isNaN(cfm) || isNaN(bfNum)) {
    return fallback(
      'default_invalid_input',
      `non-numeric input (db=${dbInF} ersh=${peakErsh} cfm=${supplyAir} bf=${bf})`
    );
  }

  if (ersh <= 0 || cfm <= 0) {
    return fallback('default_no_load', `zero or negative load / airflow (ersh=${ersh} BTU/hr, cfm=${cfm})`);
  }

  const coilAir = cfm * (1 - Math.min(0.99, Math.max(0, bfNum)));
  if (coilAir <= 0) {
    return fallback('default_no_load', `no air through the coil (cfm=${cfm}, bf=${bfNum})`);
  }

  const Cs = ASHRAE.SENSIBLE_FACTOR_SEA_LEVEL * altitudeCorrectionFactor(elevFt);
  if (Cs <= 0) return fallback('default_invalid_input', `sensible factor ${Cs} ≤ 0 (elevation ${elevFt} ft)`);

  const adpRaw = dbNum - ersh / (Cs * coilAir);
  const adpClamped = Math.max(35, Math.min(adpRaw, dbNum - 2));
  const result = Math.round(adpClamped * 10) / 10;

  const status: AdpFromLoadsStatus =
    adpRaw < 35 ? 'clamped_low' : adpRaw > dbNum - 2 ? 'clamped_high' : 'ok';

  const note =
    status === 'clamped_low'
      ? `raw ADP ${adpRaw.toFixed(1)}°F is below the 35°F minimum coil temperature — the load needs a colder coil or more air than a chilled-water coil can give; ${result}°F is used and the coil will NOT meet this load`
      : status === 'clamped_high'
        ? `raw ADP ${adpRaw.toFixed(1)}°F is within 2°F of the room dry-bulb (near-zero load); ${result}°F is used`
        : '';

  PSYCH_LOG && console.log(
    `${TAG} calculateAdpFromLoads: dbIn=${dbInF}°F ersh=${ersh}BTU/hr` +
    ` cfm=${cfm} bf=${bfNum} elev=${elevFt}ft` +
    ` → coilAir=${coilAir.toFixed(0)}CFM Cs=${Cs.toFixed(4)}` +
    ` adpRaw=${adpRaw.toFixed(2)}°F → ADP=${result}°F [${status}]`
  );

  return { adp: result, status, rawADP: adpRaw, note };
};

/**
 * calculateAdpFromLoads(dbInF, peakErsh, supplyAir, bf, elevFt?)
 *
 * Back-calculates the Apparatus Dew Point (ADP) from room sensible load.
 * ASHRAE HOF 2021, Ch.18 — ADP-bypass model:
 *
 *   Qs = Cs × supplyAir × ΔT_supply
 *   ΔT_supply = (T_room − T_ADP) × (1 − BF)   [ADP-bypass blend]
 *   ∴ T_ADP = T_room − Qs / (Cs × coilAir)
 *   where coilAir = supplyAir × (1 − BF)
 *
 * Physical constraints:
 *   Lower bound 35°F — minimum achievable CHW coil leaving air temp.
 *   Upper bound dbInF − 2°F — ADP must be meaningfully below room DB.
 *
 * ⚠️  COOLING-COIL CONCEPT ONLY.
 *   Do NOT use for desiccant dry rooms (battery Li-ion, sub-10%RH pharma).
 *
 * METHOD NOTES:
 *   • EXACT (Carrier dehumidified-air relation) when peakErsh is the EFFECTIVE room
 *     sensible heat, ERSH = RSH + BF × OA_sensible, and all supply air passes the
 *     coil. With plain room sensible heat the result is ≈ BF × (T_mixed − T_room)
 *     too warm (≈ 0.1–1°F). Check what the caller passes.
 *   • Out-of-range results are CLAMPED to [35, dbInF−2] and invalid input returns
 *     ASHRAE.DEFAULT_ADP. This function does not say so; use
 *     calculateAdpFromLoadsDetailed() when the caller needs to know.
 *   • Citation to verify: HOF 2021 Ch.18 is load calculation; the ADP/bypass-
 *     factor coil model is the classic Carrier / ASHRAE-Systems method.
 *
 * @param {number} dbInF     - room design dry-bulb (°F)
 * @param {number} peakErsh  - peak effective room sensible heat (BTU/hr)
 * @param {number} supplyAir - total supply air CFM
 * @param {number} bf        - bypass factor (0–1)
 * @param {number} elevFt    - site elevation (ft)
 * @returns {number} ADP (°F), clamped [35, dbInF−2].
 *   Returns ASHRAE.DEFAULT_ADP on invalid inputs, zero load, or zero coilAir.
 */
export const calculateAdpFromLoads = (
  dbInF: number | string,
  peakErsh: number | string,
  supplyAir: number | string,
  bf: number | string,
  elevFt: number | string = 0
): number => calculateAdpFromLoadsDetailed(dbInF, peakErsh, supplyAir, bf, elevFt).adp;

// ─────────────────────────────────────────────────────────────────────────────
// Required ADP from ESHF line
// ─────────────────────────────────────────────────────────────────────────────

/**
 * calculateRequiredADP(roomDB, roomGr, totalSensible, totalLatent, elevFt?)
 *
 * Finds the Required ADP — the WARMEST coil surface temperature that lets a
 * cooling coil hold the room at its design temperature AND humidity at the same
 * time. ESHF-line method: draw the line from the room state with sensible
 * fraction ESHF; its first intersection with the saturation curve, coming down
 * from the room dew point, is the Required ADP.
 *
 *   ESHF = totalSensible / (totalSensible + totalLatent)
 *
 *   For a candidate ADP the sensible fraction of the room → saturation(ADP) line is
 *
 *                      Cs × (roomDB − adp)
 *     S(adp) = ───────────────────────────────────────────────────
 *               Cs × (roomDB − adp) + Cl × (roomGr − satGr(adp))
 *
 *   and the Required ADP is the warmest adp with S(adp) = ESHF.
 *
 * ── S(adp) IS NOT MONOTONIC ───────────────────────────────────────────────────
 *
 *   S → 1 at the room dew point, falls as the ADP drops, reaches a minimum
 *   S_min, then rises again below freezing. So:
 *     • ESHF ≥ S_min → the line meets the saturation curve.
 *     • ESHF <  S_min → it NEVER does: no coil temperature can work.
 *   (75°F/50%RH room: S = 0.84 @ 52°F, 0.64 @ 32°F, minimum ≈ 0.635 @ ≈ 25°F.)
 *   v2.4 therefore scans downward from the room dew point for the first sign
 *   change. The pre-2.4 single bisection on [32°F, dewpoint − 0.5°F] could not
 *   tell "root below 32°F / no root" from "nearly sensible room" and returned
 *   the wrong label for both (FIX-ADP-01).
 *
 * ── OUTCOMES ──────────────────────────────────────────────────────────────────
 *
 *   'found'         → 32°F ≤ requiredADP < room dew point. Compare with plantADP:
 *                       plantADP > requiredADP → plant too warm, humidity risk
 *                       plantADP ≤ requiredADP → plant sufficient
 *
 *   'sensible_only' → ESHF ≥ 99.5% (negligible latent load) or zero / negative
 *                     total load. Coil humidity control is not a constraint.
 *
 *   'no_solution'   → NO chilled-water coil can hold this room:
 *                       • the required ADP is below 32°F (always the case when
 *                         the room dew point is ≤ 32°F — every room drier than
 *                         ≈ 25%RH at 70°F with any latent load), or
 *                       • the ESHF line never meets the saturation curve.
 *                     Needs a glycol / low-temperature DX coil, desiccant
 *                     dehumidification, or pre-cooling + reheat. `note` says which
 *                     case and, when a below-freezing ADP exists, its value.
 *
 *   'invalid_input' → non-numeric input, roomGr ≤ 0, or roomGr at / above
 *                     saturation at roomDB. This is NOT a pass: callers must
 *                     surface it as an error, never as "no humidity risk".
 *
 * ── INPUTS ────────────────────────────────────────────────────────────────────
 *
 *   totalSensible = room ERSH + OA sensible load (peakCoolingSeason)
 *   totalLatent   = room ERLH + OA latent load   (peakCoolingSeason)
 *   roomGr        = indoor humidity ratio from seasonalLoads (gr/lb)
 *                   Use peakCalcs.grIn from rdsSelector.
 *
 * ── OPEN ITEM — check at the call site ───────────────────────────────────────
 *
 *   The textbook ESHF line uses EFFECTIVE room loads: ERSH = RSH + BF × OA_sensible
 *   and ERLH = RLH + BF × OA_latent (only the bypassed fraction of the outdoor
 *   air). The INPUTS note above asks for 100% of the OA load, which draws a
 *   different line from the room point. Confirm what rdsSelector passes.
 *   Citation to verify: HOF 2021 Ch.18 is load calculation; the ESHF / ADP
 *   method is the classic Carrier / ASHRAE-Systems coil model.
 *
 * ⚠️  COOLING-COIL CONCEPT ONLY.
 *   Not applicable for desiccant dry rooms (battery Li-ion, sub-10%RH pharma).
 *   For those systems the dehumidification mechanism is adsorption, not
 *   coil condensation. ESHF analysis has no meaning for desiccant systems.
 *
 * @param {number} roomDB        - room design dry-bulb (°F)
 * @param {number} roomGr        - room indoor humidity ratio (gr/lb)
 * @param {number} totalSensible - total sensible load incl. OA (BTU/hr)
 * @param {number} totalLatent   - total latent load incl. OA (BTU/hr)
 * @param {number} elevFt        - site elevation (ft)
 *
 * @returns {{
 *   type:        'found' | 'sensible_only' | 'no_solution' | 'invalid_input',
 *   requiredADP: number | null,   — °F when type='found'; null otherwise
 *   eshf:        number,          — sensible heat factor (0–1); NaN if invalid_input
 *   note:        string,          — human-readable explanation
 * }}
 */
export const calculateRequiredADP = (
  roomDB: number | string,
  roomGr: number | string,
  totalSensible: number | string,
  totalLatent: number | string,
  elevFt: number | string = 0
): RequiredAdpResult => {
  const dbNum = parseFloat(String(roomDB));
  const grNum = parseFloat(String(roomGr));
  const sensNum = parseFloat(String(totalSensible));
  const latNum = parseFloat(String(totalLatent));

  PSYCH_LOG && console.log(
    `${TAG} calculateRequiredADP: ENTER` +
    ` roomDB=${roomDB}°F roomGr=${roomGr}gr/lb` +
    ` totalSens=${totalSensible}BTU/hr totalLat=${totalLatent}BTU/hr elev=${elevFt}ft`
  );

  const invalid = (note: string): RequiredAdpResult => {
    console.warn(`${TAG} calculateRequiredADP: invalid input — ${note}`);
    return { type: 'invalid_input', requiredADP: null, eshf: NaN, note };
  };

  if (![dbNum, grNum, sensNum, latNum].every(Number.isFinite)) {
    return invalid(
      'non-numeric input — Required ADP cannot be computed. This is NOT a "no humidity risk" result.'
    );
  }
  if (grNum <= 0) {
    return invalid(
      `room humidity ratio ${grNum} gr/lb is ≤ 0 — check the room RH / dew-point input.`
    );
  }

  const totalLoad = sensNum + latNum;
  if (totalLoad <= 0) {
    PSYCH_LOG && console.log(
      `${TAG} calculateRequiredADP: totalLoad=${totalLoad} ≤ 0 → sensible_only`
    );
    return {
      type: 'sensible_only',
      requiredADP: null,
      eshf: 1,
      note: 'Zero or net-negative total load — ADP not applicable',
    };
  }

  const eshf = sensNum / totalLoad;

  PSYCH_LOG && console.log(
    `${TAG} calculateRequiredADP: totalLoad=${totalLoad.toFixed(0)}BTU/hr` +
    ` → eshf=${eshf.toFixed(4)} (sens=${sensNum.toFixed(0)} lat=${latNum.toFixed(0)})`
  );

  if (eshf >= 0.995) {
    PSYCH_LOG && console.log(
      `${TAG} calculateRequiredADP: eshf=${eshf.toFixed(4)} ≥ 0.995 → sensible_only`
    );
    return {
      type: 'sensible_only',
      requiredADP: null,
      eshf,
      note: 'ESHF ≥ 99.5% — negligible latent load, any CHW coil controls humidity',
    };
  }

  const Patm = sitePressure(elevFt);
  const satGr = (tF: number): number => {
    const tC = ((tF - 32) * 5) / 9;
    const Es = saturationPressure(tC);
    if (Patm <= Es) return 500;
    return Math.max(0, ((EPSILON * Es) / (Patm - Es)) * ASHRAE.GR_PER_LB);
  };

  if (grNum >= satGr(dbNum)) {
    return invalid(
      `room humidity ratio ${grNum.toFixed(2)} gr/lb is at or above saturation at ${dbNum}°F — check the inputs.`
    );
  }

  const cf = altitudeCorrectionFactor(elevFt);
  const Cs = ASHRAE.SENSIBLE_FACTOR_SEA_LEVEL * cf;
  const Cl = ASHRAE.LATENT_FACTOR_SEA_LEVEL * cf;

  // Room dew point: above it the coil would ADD moisture, so it is the upper limit.
  let dpLo = -148;
  let dpHi = dbNum;
  for (let i = 0; i < 80; i++) {
    const mid = (dpLo + dpHi) / 2;
    if (satGr(mid) < grNum) dpLo = mid;
    else dpHi = mid;
    if (dpHi - dpLo < 0.001) break;
  }
  const roomDewPointF = (dpLo + dpHi) / 2;

  // f(adp) = S(adp) − ESHF.  f > 0 at the room dew point (S → 1 > ESHF).
  const f = (adp: number): number => {
    const sens = Cs * (dbNum - adp);
    const lat = Cl * (grNum - satGr(adp));
    const total = sens + lat;
    if (total <= 0) return 1.0;
    return sens / total - eshf;
  };

  const STEP_F = 0.1;

  /** Warmest t in [tStop, tStart] with f(t) = 0, scanning downward; null if none. */
  const warmestRoot = (tStart: number, tStop: number): number | null => {
    if (tStart <= tStop) return null;
    if (f(tStart) <= 0) return tStart;
    let warm = tStart; // f(warm) > 0
    const steps = Math.ceil((tStart - tStop) / STEP_F);
    for (let k = 1; k <= steps; k++) {
      const cold = Math.max(tStop, tStart - k * STEP_F);
      if (f(cold) <= 0) {
        let lo = cold;
        let hi = warm;
        for (let i = 0; i < 60 && hi - lo > 0.001; i++) {
          const mid = (lo + hi) / 2;
          if (f(mid) <= 0) lo = mid;
          else hi = mid;
        }
        return (lo + hi) / 2;
      }
      warm = cold;
    }
    return null;
  };

  PSYCH_LOG && console.log(
    `${TAG} calculateRequiredADP: roomDP=${roomDewPointF.toFixed(2)}°F eshf=${eshf.toFixed(4)}` +
    ` Cs=${Cs.toFixed(4)} Cl=${Cl.toFixed(4)} Patm=${Patm.toFixed(2)}hPa — scanning down to 32°F`
  );

  const chwRoot = warmestRoot(roomDewPointF, 32);
  if (chwRoot !== null) {
    const requiredADP = Math.round(chwRoot * 10) / 10;
    PSYCH_LOG && console.log(
      `${TAG} calculateRequiredADP: ✅ type=found requiredADP=${requiredADP}°F eshf=${eshf.toFixed(4)}`
    );
    return { type: 'found', requiredADP, eshf, note: '' };
  }

  // Nothing at or above 32°F. Look below freezing only to make the note useful.
  const belowFreezing = warmestRoot(Math.min(roomDewPointF, 32), -40);
  const note =
    belowFreezing !== null
      ? `Required coil surface temperature is about ${(Math.round(belowFreezing * 10) / 10).toFixed(1)}°F — below freezing. ` +
        'A chilled-water coil cannot reach it. Needs a glycol / low-temperature DX coil, desiccant dehumidification, or pre-cooling + reheat.'
      : 'The ESHF line does not meet the saturation curve — no coil temperature can hold this room at the specified temperature and humidity. ' +
        'Supplemental dehumidification required (desiccant, separate dehumidifier, or pre-cooling + reheat).';

  PSYCH_LOG && console.warn(
    `${TAG} calculateRequiredADP: ⚠ no_solution (eshf=${eshf.toFixed(4)}, roomDP=${roomDewPointF.toFixed(1)}°F) — ${note}`
  );

  return { type: 'no_solution', requiredADP: null, eshf, note };
};