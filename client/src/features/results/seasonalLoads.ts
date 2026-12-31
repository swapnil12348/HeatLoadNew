/**
 * seasonalLoads.ts
 * Responsibility: Per-room, per-season sensible and latent load calculation.
 *
 * Reference: ASHRAE Handbook — Fundamentals (2021), Chapter 18
 *            ASHRAE 62.1-2022 (Ventilation Rate Procedure)
 *            ISPE Baseline Guide Vol.5 — Pharmaceutical Cleanrooms
 *            GMP Annex 1:2022 §4.23 — HVAC safety margins
 *
 * ── CHANGELOG v2.4 ────────────────────────────────────────────────────────────
 *
 *   FIX-SL-05 Outdoor design conditions come from outdoorConditions.ts, shared with
 *     outdoorAirLoad.ts and psychroStatePoints.ts. This file had its own copy: a 95°F
 *     dry-bulb default for EVERY season and a { db:95, rh:40 } fallback object that
 *     bypassed the season-aware RH default of WARN-SL-02. With the winter climate
 *     missing, infiltration saw a 95°F "winter" here while outdoorAirLoad used 45°F.
 *         climate data missing    before (this file)    now (all three files)
 *         winter key absent         95°F / 40%            45°F / 30%
 *         monsoon key absent        95°F / 40%            92°F / 75%
 *         winter db blank           95°F / 30%            45°F / 30%
 *     Unchanged whenever the climate fields are present.
 *   FIX-SL-06 LOG_SL now defaults to false: the trace (a console group per season and about
 *     a dozen lines per room per recalculation) is for debugging. Defaulted outdoor data,
 *     designTemp and designRH now warn UNCONDITIONALLY (they used to share the trace flag).
 *
 *   OPEN ITEMS (not changed — they change numbers, so they need your decision):
 *   • ersh = raw sensible × safetyMult × gmpSafetyMult but erlh = raw latent. computeEshf and
 *     computeReheat build the humidity-control check from these, so a sensible-only margin
 *     lifts the ESHF and makes humidity control look easier than the real room is:
 *       room 75°F/50%, raw 70k sensible + 30k latent:  required ADP 45.1°F
 *                                       × 1.15 (10% safety + 5% duct):  47.3°F
 *                                       × 1.4375 (pharma, × 1.25 GMP):  49.6°F
 *     Margins belong in capacity, not in the ratio. rawSensible / rawLatent are already returned.
 *   • Silent defaults still in place: designTemp invalid → 72°F, designRH invalid → 50%
 *     (computeRdsRow falls back to humidificationTarget instead), people count blank → 0,
 *     equipment diversity blank → 0.75 (a 25% load cut).
 *   • Citations: ISPE Baseline Guide Vol. 5 is Commissioning & Qualification; sterile-facility
 *     HVAC is in Vol. 3 and the ISPE HVAC Good Practice Guide. Not confirmed: that Annex 1
 *     §4.23 prescribes an HVAC safety margin, or the 1.25 PROCESS_SAFETY_FACTOR.
// ── CHANGELOG v2.3 ────────────────────────────────────────────────────────────
//
//   CRIT-SL-03 FIX — safetyFactor `|| 10` replaced with null-coalescing guard.
//
//     Old:
//       const safetyFactor = parseFloat(String(systemDesign?.safetyFactor)) || 10;
//
//     `|| 10` treats 0 as falsy: safetyFactor = 0 → 0 || 10 = 10.
//     Any project explicitly modelling zero safety margin (feasibility studies,
//     academic comparisons, value-engineering runs) was silently penalised with a
//     10% margin, overstating ERSH and all downstream equipment sizing by 5–10%.
//
//     Fix: identical null guard used in v2.1 for designRH and consistent with
//     the fix applied in rdsSelector v2.8 and airQuantities v2.2.
//       const parsedSf = parseFloat(String(systemDesign?.safetyFactor));
//       const safetyFactor = !isNaN(parsedSf) ? parsedSf : 10;
//
//   WARN-SL-02 FIX — ambRH `|| 0` replaced with parseDef + season-aware default.
//
//     Old:
//       const ambRH = parseFloat(String(outdoor.rh)) || 0;
//
//     When climate slice has the season key but the rh field is absent
//     (progressive form save), outdoor.rh is undefined → NaN → ambRH = 0%.
//     grOut ≈ 0 at 0% RH → infilLat ≈ 0, eliminating the dominant monsoon
//     latent load. Fix: parseDef with monsoon=75, winter=30, summer=40 defaults.
 *
 * ── CHANGELOG v2.2 ────────────────────────────────────────────────────────────
 *
 *   ductHeatGain applied additively with safetyFactor (ASHRAE HOF Ch.18 method).
 *
 *     Excel row 80: SA duct heat gain & leak loss (%) is applied as a separate
 *     additive percentage on RSH alongside the safety factor.
 *     Combined: safetyMult = 1 + (safetyFactor + ductHeatGain) / 100
 *
 *     This correctly treats duct gain as a distinct loss mechanism from the
 *     engineering safety margin — not a compounded multiplier:
 *       duct + safety = 1.15× (additive Excel method)
 *       duct × safety = 1.155× (multiplicative — NOT what Excel does)
 *
 *     For a typical project (safety=10%, duct=5%): 1.15× vs previous 1.10×.
 *     That's approximately 5% understatement of ERSH for every room fixed.
 *     For rooms with high envelope loads (pharma, semiconductor fabs),
 *     this was the second-largest systematic error after the reheater omission.
 *
 *     ductHeatGain read from systemDesign — defaults to 0 when not set
 *     (safe fallback for old Redux state without the field, e.g. after
 *     upgrading from a project saved before v2.4 of projectSlice).
 *
 * ── CHANGELOG v2.1 ────────────────────────────────────────────────────────────
 *
 *   CRIT-SL-01 FIX — rhIn: `|| 50` replaced with null-coalescing guard.
 *
 *     Old:
 *       const rhIn = parseFloat(room.designRH) || 50;
 *
 *     The `|| 50` pattern in JavaScript treats 0 as falsy:
 *       parseFloat(0) = 0  →  0 || 50 = 50   ← WRONG for dry rooms
 *
 *     For any room with designRH = 0 (battery dry rooms, pharma dry-powder,
 *     Li-ion cell assembly), rhIn was silently set to 50%RH.
 *
 *     Fix: identical null guard already used correctly in rdsSelector.ts:
 *       const raRH = room.designRH != null ? parseFloat(room.designRH) : 50;
 *     Applied consistently here: 0 passes through correctly; only null/undefined
 *     falls back to the 50%RH default.
 *
 * ── CHANGELOG v2.0 ────────────────────────────────────────────────────────────
 *
 *   BUG-SL-01 [CRITICAL ★]: ASHRAE.SENSIBLE_FACTOR undefined → NaN cascade.
 *   BUG-SL-02 [LOW]: ASHRAE.KW_TO_BTU replaced with KW_TO_BTU_HR from units.ts.
 *   BUG-SL-03 [LOW]: Local cToF() removed — was a duplicate of utils/units.ts.
 *   BUG-SL-04 [CONFIRMED NOT A BUG]: FIX HIGH-07 double diversity.
 *
 * ── LOAD COMPONENTS (all in BTU/hr) ──────────────────────────────────────────
 *
 *   Sensible:
 *     1. Envelope        — CLTD/CLF method via envelopeCalc.ts
 *     2. People          — sensiblePerPerson × count (HOF Ch.18 Table 1)
 *     3. Lighting        — W/ft² × area × BTU_PER_WATT × schedFactor × ballastFactor
 *     4. Equipment       — kW × KW_TO_BTU_HR × sensibleFraction × diversityFactor
 *     5. Infiltration    — Cs × CFM × ΔT°F
 *
 *   Latent:
 *     1. People          — latentPerPerson × count
 *     2. Equipment       — kW × KW_TO_BTU_HR × latentFraction × diversityFactor
 *     3. Infiltration    — Cl × CFM × Δgr/lb
 *
 * ── SAFETY FACTOR POLICY ─────────────────────────────────────────────────────
 *
 *   safetyMult = 1 + (safetyFactor + ductHeatGain) / 100
 *
 *   Applied to ERSH only (sensible room load).
 *   erlh = rawLatent — no safety factor on latent load.
 *   Applying a safety factor to latent distorts SHR and coil selection.
 *   ASHRAE methodology: safety factors are applied at equipment selection,
 *   not at the load calculation level.
 *   GMP rooms: additional PROCESS_SAFETY_FACTOR (1.25×) on sensible per
 *   ISPE Baseline Guide Vol.5 / GMP Annex 1:2022 §4.23.
 *
 * ── UNIT CONVENTIONS ─────────────────────────────────────────────────────────
 *
 *   Temperatures  — °F throughout (room designTemp converted from °C here)
 *   Humidity      — gr/lb
 *   Airflow       — CFM
 *   Area          — ft²  (converted from m² at call site)
 *   Volume        — ft³  (converted from m³ at call site)
 *
 * ── SIGN CONVENTION ──────────────────────────────────────────────────────────
 *
 *   Positive = heat INTO conditioned space (cooling load)
 *   Negative = heat OUT of conditioned space (heating load / heat loss)
 */

import { calculateGrains } from '../../utils/psychro';
import { cToF, KW_TO_BTU_HR } from '../../utils/units';
import ASHRAE from '../../constants/ashrae';
import { resolveOutdoorCondition } from './outdoorConditions';
import {
  calcTotalEnvelopeGain,
  EnvelopeElements,
} from '../../utils/envelopeAggregator';

// @ts-ignore - Ignore missing types until envelopeCalc.js is converted
import { calcInfiltrationGain } from '../../utils/envelopeCalc';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type Season = 'summer' | 'monsoon' | 'winter';

export interface RoomState {
  designTemp?: number | string;
  designRH?: number | string;
  ventCategory?: string;
  [key: string]: any; // Allow other properties
}

export interface EnvelopeState {
  elements?: EnvelopeElements;
  internalLoads?: {
    people?: {
      count?: number | string;
      sensiblePerPerson?: number | string;
      latentPerPerson?: number | string;
    };
    lights?: {
      useSchedule?: number | string;
      ballastFactor?: number | string;
      wattsPerSqFt?: number | string;
    };
    equipment?: {
      kw?: number | string;
      sensiblePct?: number | string;
      latentPct?: number | string;
      diversityFactor?: number | string;
    };
  };
  infiltration?: any; // Type to match inf param in envelopeCalc
}

export interface ClimateState {
  outside?: Record<string, { db?: string | number; rh?: string | number }>;
}

export interface SystemDesignState {
  safetyFactor?: number | string;
  ductHeatGain?: number | string;
  [key: string]: any;
}

export interface SeasonalLoadResult {
  ersh: number;
  erlh: number;
  grains: number;
  dbInF: number;
  grIn: number;
  grOut: number;
  envelopeGain: number;
  pplSens: number;
  pplLat: number;
  lightsSens: number;
  equipSens: number;
  equipLatent: number;
  infilSens: number;
  infilLat: number;
  infilCFM: number;
  rawSensible: number;
  rawLatent: number;
  safetyMult: number;
  gmpSafetyMult: number;
}

// ── Diagnostic logging ──────────────────────────────────────────────────────
// LOG_SL gates the TRACE (_log, console.group) and the informational DIAG warnings.
// v2.4: false by default. Data-quality problems that change the numbers use _warnAlways.
const LOG_SL = false;

const _log  = (...a: any[]) => { if (LOG_SL) console.log ('[seasonalLoads]',   ...a); };
const _warn = (...a: any[]) => { if (LOG_SL) console.warn('[seasonalLoads] ⚠', ...a); };
const _err  = (...a: any[]) =>               console.error('[seasonalLoads] ✗', ...a);
const _warnAlways = (...a: any[]) =>         console.warn ('[seasonalLoads] ⚠', ...a);

const _badNum = (val: any, field: string): boolean => {
  if (typeof val !== 'number' || !isFinite(val)) {
    _err(`NaN/invalid  field="${field}"  got=${JSON.stringify(val)}`);
    return true;
  }
  return false;
};

// ── Helpers ───────────────────────────────────────────────────────────────────

const parseDef = (val: any, fallback: number): number => {
  const parsed = parseFloat(String(val));
  return !isNaN(parsed) ? parsed : fallback;
};

// ── Main export ───────────────────────────────────────────────────────────────

/**
 * calculateSeasonLoad
 *
 * Computes the full sensible and latent cooling/heating load for one room
 * in one season. Returns a rich object consumed by rdsSelector.ts.
 *
 * @param room           - room state from roomSlice
 * @param envelope       - envelope state for this room from envelopeSlice
 * @param climate        - full climate state (state.climate)
 * @param season         - 'summer' | 'monsoon' | 'winter'
 * @param systemDesign   - state.project.systemDesign
 * @param altCf          - altitude correction factor (dimensionless, 0–1).
 *                         Passed through for signature compatibility.
 *                         ⚠ VERIFY: confirm that calcInfiltrationGain() inside
 *                         envelopeCalc.js applies altCf to its internal Cs (1.1)
 *                         and Cl (0.68) constants. If it uses sea-level constants
 *                         without correction, infiltration loads are overstated by
 *                         ~1/altCf (≈20% at 5,000 ft). See WARN-SL-01.
 * @param elevation      - site elevation (ft) — used for Patm-corrected gr
 * @param floorAreaFt2   - room floor area in ft² (pre-converted from m²)
 * @param volumeFt3      - room volume in ft³ (pre-converted from m³)
 * @param latitude       - project latitude (decimal degrees)
 * @param dailyRange     - full daily DB swing (°F). 0 = use CLTD defaults.
 */


export const calculateSeasonLoad = (
  room: RoomState,
  envelope: EnvelopeState | null | undefined,
  climate: ClimateState,
  season: Season,
  systemDesign: SystemDesignState,
  altCf: number, // Required for signature compatibility even if unused directly here
  elevation: number,
  floorAreaFt2: number,
  volumeFt3: number,
  latitude: number = 28,
  dailyRange: number = 0
): SeasonalLoadResult => {
  if (LOG_SL) console.group(`[seasonalLoads] ── ${season} ──`);
  try{

  const env = envelope || { internalLoads: {}, infiltration: {} };
  const int = env.internalLoads || {};
  const inf = env.infiltration || {};

  // ── Outdoor conditions ──────────────────────────────────────────────────────
  // v2.4: shared resolver (outdoorConditions.ts). DIAG-SL-01: a defaulted outdoor condition
  // makes outdoor ΔT and Δgr (and so infiltration) season-invariant or simply invented —
  // check climateSlice: all three seasons must be populated before the RDS recalculates.
  const outdoorCond = resolveOutdoorCondition(climate, season);
  if (outdoorCond.dbDefaulted || outdoorCond.rhDefaulted) {
    _warnAlways(
      `DIAG-SL-01 [${season}]: outdoor ` +
      `${[outdoorCond.dbDefaulted && 'dry-bulb', outdoorCond.rhDefaulted && 'RH'].filter(Boolean).join(' and ')} ` +
      `missing from climate.outside.${season} — using built-in default ` +
      `${outdoorCond.db}°F / ${outdoorCond.rh}%RH, NOT project data.`
    );
  }
  const dbOut = outdoorCond.db;
  const ambRH = outdoorCond.rh;

  // Outdoor grains at site elevation (not sea level — Patm affects humidity ratio).
  const grOut = calculateGrains(dbOut, ambRH, elevation);

  // ── Indoor conditions ───────────────────────────────────────────────────────
  // designTemp stored in °C in roomSlice. cToF() from units.ts returns null on
  // invalid input — fall back to 72°F if not set.
  const dbInFRaw = cToF(room.designTemp);
  const dbInF = dbInFRaw === null ? 72 : dbInFRaw;
  if (dbInFRaw === null) {
    _warnAlways(`[${season}]: room.designTemp="${room.designTemp}" is not a number — using the 72°F default.`);
  }

  // CRIT-SL-01 FIX: null-coalescing guard replaces || 50 pattern.
  // room.designRH != null preserves 0 (0 != null is true in JS).
  // Only null or undefined falls back to the 50%RH default.
  const parsedRhIn = parseFloat(String(room.designRH));
  const rhIn = !isNaN(parsedRhIn) ? parsedRhIn : 50;
  if (isNaN(parsedRhIn)) {
    _warnAlways(`[${season}]: room.designRH="${room.designRH}" is not a number — using the 50%RH default.`);
  }

  const grIn = calculateGrains(dbInF, rhIn, elevation);
  if (_badNum(grOut, `grOut[${season}]`)) { /* logged */ }
if (_badNum(grIn,  `grIn[${season}]`))  { /* logged */ }

  // ── 1. Envelope gain ────────────────────────────────────────────────────────
  const envelopeGain = calcTotalEnvelopeGain(
    env.elements,
    climate,
    dbInF,
    season,
    latitude,
    dailyRange
  );

  // DIAG-SL-02: suppressed diurnal solar correction (P3 audit — computeRdsRow.ts).
// dailyRange=0 sets CLTD correction factor to 1.0, understating peak summer
// solar gain on west/east walls by 10–20% in non-equatorial climates.
// dailyRange affects CLTD correction on solar/transmission gains — only meaningful
// for cooling seasons. Winter heating load (STEP 1 in heatingHumid) doesn't use
// CLTD, so suppress this warning for winter to avoid misleading output.
if (dailyRange === 0 && latitude > 15 && season !== 'winter') {
  const seasonLabel = season === 'summer'
    ? 'Peak summer ERSH'
    : 'Monsoon peak ERSH';
  _warn(
    `DIAG-SL-02 [${season}]: dailyRange=0 at lat=${latitude.toFixed(1)}° — ` +
    `diurnal CLF/CLTD correction suppressed. ${seasonLabel} likely understated. ` +
    `Set project dailyRange (typical: 18–20°F for Delhi June, 12°F monsoon). ` +
    `P3: dailyRange ?? 0 in rdsSelector.ts silently kills this correction.`
  );
}

// DIAG-SL-03: envelope zero — dominant cause of flat ERSH across seasons.
// Interior rooms (no exterior envelope) will show zero here, making all
// seasonal ERSH equal to internal loads only (season-invariant by definition).
if (envelopeGain === 0) {
  _warn(
    `DIAG-SL-03 [${season}]: envelopeGain=0 — room is fully interior (no envelope ` +
    `elements) OR calcTotalEnvelopeGain returned 0. ` +
    `ERSH will be identical across all three seasons (internal loads only). ` +
    `If the room has exterior walls, roof, or glazing, check envelopeSlice: ` +
    `verify env.elements is non-empty for this room. ` +
    `This is the expected root cause of the flat-ERSH P0-C pattern.`
  );
}

  // ── 2. People (ASHRAE HOF 2021 Ch.18 Table 1) ──────────────────────────────
  // CLF = 1.0 assumed — occupants present 100% of occupied hours.
  const pplCount = parseFloat(String(int.people?.count)) || 0;
  const pplSens =
    pplCount * (parseDef(int.people?.sensiblePerPerson, ASHRAE.PEOPLE_SENSIBLE_SEATED));
  const pplLat =
    pplCount * (parseDef(int.people?.latentPerPerson, ASHRAE.PEOPLE_LATENT_SEATED));

  // ── 3. Lighting ─────────────────────────────────────────────────────────────
  const schedFactor = parseDef(int.lights?.useSchedule, 100) / 100;
  const ballastFactor = parseDef(int.lights?.ballastFactor, ASHRAE.LIGHTING_BALLAST_FACTOR);

  const lightsSens =
    (parseFloat(String(int.lights?.wattsPerSqFt)) || 0) *
    floorAreaFt2 *
    ASHRAE.BTU_PER_WATT *
    schedFactor *
    ballastFactor;

  // ── 4. Equipment ───────────────────────────────────────────────────────────
  const equipKW = parseFloat(String(int.equipment?.kw)) || 0;
  const equipSensPct = parseDef(int.equipment?.sensiblePct, 100) / 100;
  const equipLatPct = parseDef(int.equipment?.latentPct, 0) / 100;
  const diversityFactor = parseDef(
    int.equipment?.diversityFactor,
    ASHRAE.PROCESS_DIVERSITY_FACTOR
  );

  const equipSens = equipKW * KW_TO_BTU_HR * equipSensPct * diversityFactor;
  const equipLatent = equipKW * KW_TO_BTU_HR * equipLatPct * diversityFactor;

  // ── 5. Infiltration ────────────────────────────────────────────────────────
  const { sensible: infilSens, latent: infilLat, cfm: infilCFM } = calcInfiltrationGain(
    inf,
    room,
    volumeFt3,
    dbOut,
    dbInF,
    grIn,
    grOut,
    elevation
  );

  // ── Totals ──────────────────────────────────────────────────────────────────
  const rawSensible = envelopeGain + pplSens + lightsSens + equipSens + infilSens;
  const rawLatent = pplLat + equipLatent + infilLat;

  // ── Safety factors (sensible only) ─────────────────────────────────────────
  //
  // safetyMult = 1 + (safetyFactor + ductHeatGain) / 100
  //
  // Applied ADDITIVELY to match the Excel row-80 method:
  //   Excel: RSH × (ductGainPct + safetyPct) / 100 as a single line item.
  //   This means 10% safety + 5% duct = 1.15× multiplier (not 1.10 × 1.05 = 1.155×).
  //
  // ductHeatGain defaults to 0 safely — old Redux state without this field
  // (saved before projectSlice v2.4) won't NaN-cascade; it just applies no duct gain.
  //
  // erlh deliberately excludes safetyMult — applying a safety factor to latent
  // distorts the SHR and coil selection (ASHRAE methodology).
  //
  // gmpSafetyMult: 1.25× for pharma rooms per ISPE / GMP Annex 1.
  // Applied as a MULTIPLICATIVE factor on top of the combined safetyMult.
  const parsedSf = parseFloat(String(systemDesign?.safetyFactor));
  const safetyFactor = !isNaN(parsedSf) ? parsedSf : 10;
  const ductHeatGain = parseFloat(String(systemDesign?.ductHeatGain)) || 0;
  const safetyMult = 1 + (safetyFactor + ductHeatGain) / 100;

  const gmpSafetyMult =
    room.ventCategory === 'pharma' ? ASHRAE.PROCESS_SAFETY_FACTOR : 1.0;

  const ersh = Math.round(rawSensible * safetyMult * gmpSafetyMult);
  const erlh = Math.round(rawLatent); // no safetyMult on latent

  // DIAG-SL-04: full component breakdown.
// Three consecutive groups ([summer]/[monsoon]/[winter]) let you instantly see
// whether envelope and infiltration vary across seasons or are flatlined.
// If envelope=0 in all three: interior room — flat ERSH is correct, not a bug.
// If envelope≠0 but identical: calcTotalEnvelopeGain is not applying season. Dig there.
// If infil is identical but outdoor fallback was flagged by DIAG-SL-01: climate data missing.
_log(
  `psych: dbOut=${dbOut}°F ambRH=${ambRH}% grOut=${grOut.toFixed(2)} gr/lb | ` +
  `dbInF=${dbInF}°F rhIn=${rhIn}% grIn=${grIn.toFixed(2)} gr/lb`
);
_log(
  `sensible components (BTU/hr): ` +
  `envelope=${Math.round(envelopeGain)} | people=${Math.round(pplSens)} | ` +
  `lights=${Math.round(lightsSens)} | equip=${Math.round(equipSens)} | ` +
  `infil=${Math.round(infilSens)} [CFM=${(infilCFM || 0).toFixed(0)}] | ` +
  `rawSens=${Math.round(rawSensible)}`
);
_log(
  `latent components (BTU/hr): ` +
  `people=${Math.round(pplLat)} | equip=${Math.round(equipLatent)} | ` +
  `infil=${Math.round(infilLat)} | rawLat=${Math.round(rawLatent)}`
);
_log(
  `result: safetyMult=${safetyMult.toFixed(3)}` +
  `${gmpSafetyMult > 1 ? ` × gmpSafetyMult=${gmpSafetyMult.toFixed(2)} (pharma)` : ''} | ` +
  `ersh=${ersh} BTU/hr | erlh=${erlh} BTU/hr`
);

  return {
    // Primary outputs consumed by rdsSelector
    ersh,
    erlh,

    // Psychrometric state
    grains: grOut,
    dbInF,
    grIn,
    grOut,

    // Load component breakdown — for Equipment ON/OFF delta display
    envelopeGain,
    pplSens,
    pplLat,
    lightsSens,
    equipSens,
    equipLatent,
    infilSens,
    infilLat,
    infilCFM,

    // Pre-safety totals — used by downstream selectors
    rawSensible,
    rawLatent,

    // Safety multipliers — carried forward for rdsSelector equipment sizing
    safetyMult,
    gmpSafetyMult,
  };
}finally{
  if (LOG_SL) console.groupEnd();
}
};