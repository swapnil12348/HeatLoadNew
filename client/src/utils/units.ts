/**
 * units.ts
 * Responsibility: Unit conversion helpers used across the entire codebase.
 *
 * All functions are pure — no side effects, no imports.
 * Organised by conversion family so callers can import only what they need.
 *
 * ── NAMING CONVENTION ─────────────────────────────────────────────────────────
 *
 *   xToY(value)   — converts a single value from unit X to unit Y
 *   xFromY(value) — inverse of xToY (alias pattern)
 *
 *   Constants exported as SCREAMING_SNAKE_CASE for non-function contexts
 *   (e.g. column widths, display strings, table lookups).
 *
 * ── INPUT GUARD PATTERN ───────────────────────────────────────────────────────
 *
 *   Temperature (and other signed) conversions use an explicit NaN/null guard
 *   and return null for invalid input:
 *     fToC(null) → null          (NOT (0 − 32) × 5/9 = −17.78°C)
 *
 *   Every other conversion goes through num(), which returns 0 for missing or
 *   invalid input.
 *
 *   ⚠️  HAZARD (review item C2) — num() turns missing data into a valid-looking 0.
 *   The earlier rationale ("0 is a safe default for airflow, area and power")
 *   does not hold in a load calculation. A room with a blank floor area becomes
 *   0 ft², its lighting / equipment / people loads become 0, and the result looks
 *   like a valid, SMALLER load — the non-conservative direction:
 *     m2ToFt2(undefined) → 0     cfmToLs('') → 0     wToBtuHr('abc') → 0
 *     m2ToFt2('12abc')   → 129.17 (trailing garbage silently ignored)
 *   Behaviour is deliberately UNCHANGED in v2.2: making these NaN-propagating
 *   shows every blank field as NaN across the UI, so it has to be done together
 *   with "incomplete input" handling in the callers. units.test.ts pins today's
 *   behaviour so the change will be a deliberate edit, not an accident.
 *
 * ── CHANGELOG v2.2 ────────────────────────────────────────────────────────────
 *
 *   Constants are now derived from their exact definitions (international foot
 *   0.3048 m, lb 0.45359237 kg, BTU(IT) 1055.05585262 J, US gallon 3.785411784 L,
 *   inHg 3386.389 Pa). Several were rounded to 6 significant figures and
 *   labelled "exact" in comments. Largest change: 5×10⁻⁷ relative.
 *
 *   PSYCHRO_SANITY_CHECKS removed. 5 of its 12 reference values disagreed with
 *   psychro.ts AND with independent references (psychrolib, CoolProp):
 *     dewPointF −35.1 (true −29.1: that is the supercooled-LIQUID dew point),
 *     dewPointC −37.3 (true −33.9), wetBulbF 34.0 at 70°F/1%RH (true 43.8),
 *     enthalpyBtuLb 16.81 (true 16.97), denver.grains 58.2 (true 59.5).
 *   The checks were never executed. Verified vectors now live in psychro.test.ts.
 *
 *   Added deltaFToDeltaC / deltaCToDeltaF — temperature DIFFERENCES (no ±32
 *   offset; fToC on a ΔT is wrong by 17.8°C).
 *
 * ── CHANGELOG v2.0 ────────────────────────────────────────────────────────────
 *
 *   BUG-UNITS-01: Added g/kg ↔ gr/lb converters (gPerKgToGrPerLb etc.)
 *     ASHRAE Fundamentals tables express W in g/kg; app uses gr/lb internally.
 *     Ad-hoc factor 0.437 found in two places was WRONG — correct is ×7 exactly.
 *
 *   BUG-UNITS-02: Added Pa ↔ hPa converters (hpaToPa, paToHpa).
 *     Bridges psychro internals (hPa) with SI output layer.
 *
 *   BUG-UNITS-03: Added kg/kg → gr/lb converter (kgPerKgToGrPerLb).
 *     kg/kg and lb/lb are numerically identical. ×7000 exactly.
 *
 *   BUG-UNITS-04: Added hPa ↔ inHg converters (hpaToInHg, inHgToHpa).
 *     Bridges sitePressure() output with ASHRAE climate data format.
 *
 *   Added: lbPerHrToKgPerHr / kgPerHrToLbPerHr — for humidifier capacity sizing.
 */

// ══════════════════════════════════════════════════════════════════════════════
// INTERNAL GUARD HELPERS
// ══════════════════════════════════════════════════════════════════════════════

/**
 * Lenient parse: missing / invalid input becomes 0.
 * ⚠️ See the HAZARD note in the file header before using this for anything
 * where 0 is not a legitimate value.
 */
export const num = (v: number | string | null | undefined): number => {
  if (v === null || v === undefined) return 0;
  return parseFloat(String(v)) || 0;
};

/**
 * Safe parse for signed values where invalid input must NOT default to 0.
 * Returns null for NaN/undefined/null input so callers can detect bad data.
 * Used for temperature conversions.
 */
const numOrNull = (v: number | string | null | undefined): number | null => {
  if (v === null || v === undefined) return null;
  const n = parseFloat(String(v));
  return isNaN(n) ? null : n;
};

// ══════════════════════════════════════════════════════════════════════════════
// LENGTH
// ══════════════════════════════════════════════════════════════════════════════

/** 1 ft = 0.3048 m — exact by definition (international foot, 1959). */
export const FT_TO_M = 0.3048;

/** 1 ft = 304.8 mm (exact) */
export const FT_TO_MM = 304.8;

export const ftToMm = (ft: number | string): number     => num(ft)   * FT_TO_MM;
export const mmToFt = (mm: number | string): number     => num(mm)   / FT_TO_MM;
export const inchToMm = (inch: number | string): number => num(inch) * 25.4;
export const mmToInch = (mm: number | string): number   => num(mm)   / 25.4;

// ══════════════════════════════════════════════════════════════════════════════
// AREA
// ══════════════════════════════════════════════════════════════════════════════

/** 1 m² = 1/0.3048² ft² = 10.7639104167… ft² (exact, derived from the foot). */
export const M2_TO_FT2 = 1 / (FT_TO_M * FT_TO_M);

export const m2ToFt2 = (m2: number | string): number => num(m2) * M2_TO_FT2;
export const ft2ToM2 = (ft2: number | string): number => num(ft2) / M2_TO_FT2;

// ══════════════════════════════════════════════════════════════════════════════
// VOLUME
// ══════════════════════════════════════════════════════════════════════════════

/** 1 m³ = 1/0.3048³ ft³ = 35.3146667215… ft³ (exact, derived from the foot). */
export const M3_TO_FT3 = 1 / (FT_TO_M * FT_TO_M * FT_TO_M);

export const m3ToFt3 = (m3: number | string): number => num(m3) * M3_TO_FT3;
export const ft3ToM3 = (ft3: number | string): number => num(ft3) / M3_TO_FT3;

// ══════════════════════════════════════════════════════════════════════════════
// TEMPERATURE
// ══════════════════════════════════════════════════════════════════════════════

/**
 * cToF(celsius)
 * Uses numOrNull guard — returns null for invalid input.
 * Callers should check for null before using result in calculations.
 */
export const cToF = (celsius: number | string | null | undefined): number | null => {
  const c = numOrNull(celsius);
  return c === null ? null : c * 9 / 5 + 32;
};

/**
 * fToC(fahrenheit)
 * Uses numOrNull guard — returns null for invalid input.
 */
export const fToC = (fahrenheit: number | string | null | undefined): number | null => {
  const f = numOrNull(fahrenheit);
  return f === null ? null : (f - 32) * 5 / 9;
};

/**
 * Temperature DIFFERENCE conversions — no ±32 offset.
 * A 18°F rise is a 10°C rise; fToC(18) would say −7.8°C.
 */
export const deltaFToDeltaC = (deltaF: number | string | null | undefined): number | null => {
  const d = numOrNull(deltaF);
  return d === null ? null : d * 5 / 9;
};

export const deltaCToDeltaF = (deltaC: number | string | null | undefined): number | null => {
  const d = numOrNull(deltaC);
  return d === null ? null : d * 9 / 5;
};

// ══════════════════════════════════════════════════════════════════════════════
// ENERGY / POWER
// ══════════════════════════════════════════════════════════════════════════════

/**
 * 1 W = 3600 / 1055.05585262 BTU(IT)/hr = 3.41214163… BTU/hr
 * (BTU(IT) = 1055.05585262 J, exact by definition of the IT calorie.)
 */
export const W_TO_BTU_HR  = 3600 / 1055.05585262;
export const BTU_HR_TO_W  = 1 / W_TO_BTU_HR;

export const wToBtuHr  = (w: number | string): number      => num(w)      * W_TO_BTU_HR;
export const btuHrToW  = (btuHr: number | string): number  => num(btuHr)  * BTU_HR_TO_W;

/** W/ft² → BTU/hr·ft² (same scalar as W → BTU/hr, area cancels) */
export const wPerFt2ToBtuHrFt2 = (wPerFt2: number | string): number => num(wPerFt2) * W_TO_BTU_HR;

/** 1 kW = 3412.14163… BTU/hr */
export const KW_TO_BTU_HR = W_TO_BTU_HR * 1000;
export const BTU_HR_TO_KW = 1 / KW_TO_BTU_HR;

export const kwToBtuHr = (kw: number | string): number     => num(kw)     * KW_TO_BTU_HR;
export const btuHrToKw = (btuHr: number | string): number  => num(btuHr)  * BTU_HR_TO_KW;

/** 1 ton of refrigeration = 12,000 BTU/hr (≈ 3.5169 kW) */
export const BTU_PER_TON  = 12000;
export const BTU_HR_TO_TR = 1 / BTU_PER_TON;
export const TR_TO_BTU_HR = BTU_PER_TON;

export const btuHrToTr = (btuHr: number | string): number => num(btuHr) * BTU_HR_TO_TR;
export const trToBtuHr = (tr: number | string): number    => num(tr)    * TR_TO_BTU_HR;

export const kwToTr = (kw: number | string): number => btuHrToTr(kwToBtuHr(kw));
export const trToKw = (tr: number | string): number => btuHrToKw(trToBtuHr(tr));

/** 1 MBH = 1000 BTU/hr */
export const BTU_HR_TO_MBH = 1 / 1000;

export const btuHrToMbh = (btuHr: number | string): number => num(btuHr) / 1000;

// ══════════════════════════════════════════════════════════════════════════════
// HUMIDITY
// ══════════════════════════════════════════════════════════════════════════════

/**
 * 7000 grains = 1 lb water vapour (exact).
 * NOTE: psychro.ts reads ASHRAE.GR_PER_LB instead — two sources of one constant.
 * To be single-sourced when constants/ashrae.ts is reviewed.
 */
export const GR_PER_LB = 7000;

/** Converts humidity ratio from gr/lb to lb/lb. */
export const grToLb = (grains: number | string): number => num(grains) / GR_PER_LB;

/** Converts humidity ratio from lb/lb to gr/lb. */
export const lbToGr = (lb: number | string): number => num(lb) * GR_PER_LB;

// ── g/kg ↔ gr/lb ─────────────────────────────────────────────────────────────
// ASHRAE Fundamentals tables (Ch.1, 2, 6) express humidity ratio in g/kg.
// The app uses gr/lb internally. Conversion is exactly ×7 (7000/1000).

export const gPerKgToGrPerLb = (gPerKg: number | string): number => num(gPerKg) * 7;
export const grPerLbToGPerKg = (grPerLb: number | string): number => num(grPerLb) / 7;

// ── kg/kg (= lb/lb) ↔ gr/lb ──────────────────────────────────────────────────
// kg/kg and lb/lb humidity ratios are numerically identical.

export const kgPerKgToGrPerLb = (kgKg: number | string): number => num(kgKg) * GR_PER_LB;
export const grPerLbToKgPerKg = (grPerLb: number | string): number => num(grPerLb) / GR_PER_LB;

// ══════════════════════════════════════════════════════════════════════════════
// AIRFLOW
// ══════════════════════════════════════════════════════════════════════════════

/** 1 m³/s = 60 × (1/0.3048³) ft³/min = 2118.88000… CFM */
export const M3S_TO_CFM = M3_TO_FT3 * 60;

export const m3sToCfm = (m3s: number | string): number => num(m3s) * M3S_TO_CFM;
export const cfmToM3s = (cfm: number | string): number => num(cfm) / M3S_TO_CFM;

/** 1 L/s = 2.11888000… CFM */
export const LS_TO_CFM = M3S_TO_CFM / 1000;

export const lsToCfm = (ls: number | string): number  => num(ls)  * LS_TO_CFM;
export const cfmToLs = (cfm: number | string): number => num(cfm) / LS_TO_CFM;

// ══════════════════════════════════════════════════════════════════════════════
// PRESSURE
// ══════════════════════════════════════════════════════════════════════════════

/** 1 inHg = 3386.389 Pa (conventional, at 0°C) */
export const IN_HG_TO_PA = 3386.389;

export const inHgToPa = (inHg: number | string): number => num(inHg) * IN_HG_TO_PA;
export const paToInHg = (pa: number | string): number   => num(pa)   / IN_HG_TO_PA;

/** 1 inWG (in. water gauge) = 249.089 Pa (conventional, water at 4°C) */
export const IN_WG_TO_PA = 249.089;

export const inWgToPa = (inWg: number | string): number => num(inWg) * IN_WG_TO_PA;
export const paToInWg = (pa: number | string): number   => num(pa)   / IN_WG_TO_PA;

// ── Pa ↔ hPa ──────────────────────────────────────────────────────────────────
// Bridges psychro internals (hPa) with SI output layer (Pa).

/** 1 hPa = 100 Pa */
export const HPA_TO_PA = 100;
export const PA_TO_HPA = 1 / HPA_TO_PA;

export const hpaToPa = (hpa: number | string): number => num(hpa) * HPA_TO_PA;
export const paToHpa = (pa: number | string): number  => num(pa)  * PA_TO_HPA;

// ── hPa ↔ inHg ────────────────────────────────────────────────────────────────
// Bridges sitePressure() output (hPa) with ASHRAE climate data tables (inHg).

/** 1 hPa = 0.0295300 inHg (derived from IN_HG_TO_PA — one source of truth) */
export const HPA_TO_IN_HG = HPA_TO_PA / IN_HG_TO_PA;

export const hpaToInHg = (hpa: number | string): number  => num(hpa)  * HPA_TO_IN_HG;
export const inHgToHpa = (inHg: number | string): number => num(inHg) / HPA_TO_IN_HG;

// ══════════════════════════════════════════════════════════════════════════════
// MASS FLOW / PIPE SIZING
// ══════════════════════════════════════════════════════════════════════════════

/** 1 US GPM = 3.785411784 L/min (US gallon = 3.785411784 L, exact) */
export const GPM_TO_LPM = 3.785411784;

export const gpmToLpm = (gpm: number | string): number => num(gpm) * GPM_TO_LPM;
export const lpmToGpm = (lpm: number | string): number => num(lpm) / GPM_TO_LPM;

// ── Steam / humidifier mass flow ──────────────────────────────────────────────

/** 1 lb = 0.45359237 kg (exact) */
export const LB_TO_KG = 0.45359237;

export const lbPerHrToKgPerHr = (lbHr: number | string): number => num(lbHr) * LB_TO_KG;
export const kgPerHrToLbPerHr = (kgHr: number | string): number => num(kgHr) / LB_TO_KG;

// ══════════════════════════════════════════════════════════════════════════════
// DISPLAY FORMATTERS
// ══════════════════════════════════════════════════════════════════════════════

/** Converts m² to ft² and returns a display string. */
export const formatArea = (m2: number | string, dp: number = 0): string =>
  `${m2ToFt2(m2).toLocaleString(undefined, {
    minimumFractionDigits: dp,
    maximumFractionDigits: dp,
  })} ft²`;

/** BTU/hr → TR, 2 decimal places. */
export const formatTR = (btuHr: number | string): string =>
  `${btuHrToTr(btuHr).toFixed(2)} TR`;

/** BTU/hr → kW, 2 decimal places. */
export const formatKW = (btuHr: number | string): string =>
  `${btuHrToKw(btuHr).toFixed(2)} kW`;