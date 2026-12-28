/**
 * psychroStatePoints.ts
 * Responsibility: Psychrometric state points for all AHU air streams.
 *
 * Reference: ASHRAE Handbook — Fundamentals (2021), Chapter 1 (Psychrometrics)
 *            ASHRAE Handbook — Fundamentals (2021), Chapter 18 (Load Calc)
 *
 * ── CHANGELOG v2.2 ────────────────────────────────────────────────────────────
 *
 *   FIX PSP-04 [HIGH] coil SHR used the RETURN-AIR state as the coil entering state.
 *     The coil process runs mixed air (MA) → supply air (SA); with any outdoor air
 *     the two differ. The reported SHR barely moved with outdoor air while the real
 *     coil SHR collapsed (monsoon OA 92°F/75%, room 70°F/50%, ADP 44°F, BF 0.06):
 *
 *        OA fraction     reported coil_shr     coil SHR, MA → SA
 *            0%               0.774                 0.774
 *           10%               0.784                 0.653
 *           30%               0.805                 0.523
 *          100% (DOAS)        0.896                 0.376
 *
 *     The SA blend in this file already used MA as the entering state; the SHR now
 *     does too. Output is unchanged for 0% outdoor air.
 *   FIX PSP-05 The file did not pass `tsc --strict`: `fields` was Record<string, string>
 *     but coil_shr / coil_contactFactor are numbers (P1-PSP-01).
 *
 *   NOT CHANGED (review): season defaults fire silently when the climate field is
 *     missing (winter 45°F/30% is far too warm for a cold site); mixing is by CFM
 *     fraction, not by mass; winter SA = RA ignores the heating supply ΔT
 *     (DT_SUPPLY_HEATING = 20°F in ashrae.ts); the local ClimateState type shadows
 *     the one in utils/types.ts.
 *
 * ── CHANGELOG v2.1 ────────────────────────────────────────────────────────────
 *
 *   MED-PSP-01 FIX — contactFactor = 1.0 in winter (was: 1 − bf).
 *
 *     Bypass Factor (BF) is a COOLING COIL concept — it represents the fraction
 *     of supply air that bypasses the cooling coil surface without making full
 *     contact (ASHRAE HOF 2021 Ch.18). It is defined only when the cooling
 *     coil is operating.
 *
 *     In winter heating mode, the cooling coil is OFF. No bypass occurs. The
 *     Contact Factor (1 − BF) has no physical meaning in this mode.
 *
 *     Fix: contactFactor = 1.0 in winter.
 *     Meaning: all supply air makes full "contact" with the heating coil
 *     (or more precisely: the bypass concept does not apply to heating mode).
 *
 *     This does not affect current output — coil_contactFactor is only exported
 *     for summer in calculateAllSeasonStatePoints. This fix prevents future code
 *     that reads winter contactFactor from silently applying a bypass correction
 *     to a non-operating coil.
 *
 * ── CHANGELOG v2.0 ────────────────────────────────────────────────────────────
 *
 *   FIX PSP-01: calculateRH(dbF, grains, elevFt) from psychro.ts replaces
 *     local rhFromGrains — uses Hyland-Wexler equation, correct for sub-zero DP.
 *
 *   FIX PSP-02: Winter uses heating mode — ADP-bypass model does not apply.
 *     CL = RA, SA = RA for winter (coil off).
 *
 *   FIX PSP-03: Moist-air Cp = 0.240 + 0.444×W used for SHR calculation.
 *     Was: dry-air Cp = 0.240 only (~1.8% error at typical HVAC conditions).
 *
 * ── AIR STREAMS MODELLED ─────────────────────────────────────────────────────
 *
 *   1. Ambient (OA)     — outdoor design conditions from climateSlice
 *   2. Fresh Air (FA)   — same as ambient (no pre-treatment assumed)
 *   3. Return Air (RA)  — room design setpoint (DB + RH)
 *   4. Mixed Air (MA)   — blend of RA + FA by CFM fraction
 *   5. Coil Leaving (CL)— saturated air at ADP (cooling only; = RA in winter)
 *   6. Supply Air (SA)  — ADP-bypass blend (cooling); = RA in winter
 *
 * ── WINTER MODEL BOUNDARY ────────────────────────────────────────────────────
 *
 *   The ADP-bypass model applies to COOLING MODE ONLY.
 *   In winter, the cooling coil is OFF:
 *     CL = RA (coil off, no dehumidification)
 *     SA = RA (supply = room setpoint, maintained by heating coil)
 *     shr = 1.0 (sensible-only heating mode)
 *     contactFactor = 1.0 (bypass concept does not apply to heating mode)
 */

import {
  calculateGrains,
  calculateEnthalpy,
  calculateWetBulb,
  calculateRH,
} from '../../utils/psychro';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type Season = 'summer' | 'monsoon' | 'winter';

export interface ClimateState {
  outside?: Record<string, { db?: string | number; rh?: string | number }>;
}

export interface AirStatePoint {
  db: string;
  wb: string;
  gr: string;
  enth: string;
  rh: string;
  db_num: number;
  wb_num: number;
  gr_num: number;
  enth_num: number;
  rh_num: number;
}

export interface PsychroStateResult {
  amb: AirStatePoint;
  fa: AirStatePoint;
  ra: AirStatePoint;
  ma: AirStatePoint;
  cl: AirStatePoint;
  sa: AirStatePoint;
  sensibleHeatRatio: string;
  contactFactor: string;
}

export interface AllSeasonsStateResult {
  [key: string]: string | number; // Dynamically generated keys like `amb_db_summer`
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Compute the full psychrometric state for one air point.
 * calculateRH from psychro.ts uses the Hyland-Wexler saturation pressure
 * equation — correct for sub-zero dew point conditions (1%RH critical facilities).
 *
 * @param dbF       - dry-bulb temperature (°F)
 * @param grains    - humidity ratio (gr/lb)
 * @param elevation - site elevation (ft)
 */
const computeStatePoint = (
  dbF: number,
  grains: number,
  elevation: number = 0
): AirStatePoint => {
  const rh = calculateRH(dbF, grains, elevation);
  const wb = calculateWetBulb(dbF, rh, elevation);
  const enth = calculateEnthalpy(dbF, grains);

  return {
    db: dbF.toFixed(1),
    wb: wb.toFixed(1),
    gr: grains.toFixed(1),
    enth: enth.toFixed(2),
    rh: rh.toFixed(1),
    db_num: dbF,
    wb_num: wb,
    gr_num: grains,
    enth_num: enth,
    rh_num: rh,
  };
};

// ── Main export ───────────────────────────────────────────────────────────────

/**
 * calculatePsychroStatePoints
 *
 * @param climate        - full climate state (state.climate)
 * @param season         - 'summer' | 'monsoon' | 'winter'
 * @param dbInF          - room design dry-bulb (°F)
 * @param rhIn           - room design RH (%)
 * @param adpF           - apparatus dew point (°F)
 * @param bf             - bypass factor (0–1)
 * @param freshAirCFM    - fresh air CFM (freshAirCheck)
 * @param supplyAir      - total supply air CFM
 * @param elevation      - site elevation (ft)
 */
export const calculatePsychroStatePoints = (
  climate: ClimateState | undefined | null,
  season: Season,
  dbInF: number,
  rhIn: number,
  adpF: number,
  bf: number,
  freshAirCFM: number,
  supplyAir: number,
  elevation: number = 0
): PsychroStateResult => {
  // ── 1. Ambient / outdoor ───────────────────────────────────────────────────
 // Season-appropriate defaults — only fire when the field is absent.
  // Using 95°F/40%RH for monsoon or winter produces wrong ambient and
  // mixed-air state points on the psychrometric chart.
  const SEASON_DB_DEF: Record<Season, number> = { summer: 95, monsoon: 92, winter: 45 };
  const SEASON_RH_DEF: Record<Season, number> = { summer: 40, monsoon: 75, winter: 30 };
  const outdoor  = climate?.outside?.[season] ?? {};
  const ambDB = isNaN(parseFloat(String(outdoor.db)))
    ? SEASON_DB_DEF[season] : parseFloat(String(outdoor.db));
  const ambRH = isNaN(parseFloat(String(outdoor.rh)))
    ? SEASON_RH_DEF[season] : parseFloat(String(outdoor.rh));
  const ambGr = calculateGrains(ambDB, ambRH, elevation);
  const amb = computeStatePoint(ambDB, ambGr, elevation);

  // ── 2. Fresh air ───────────────────────────────────────────────────────────
  const fa: AirStatePoint = { ...amb };

  // ── 3. Return air (room setpoint) ──────────────────────────────────────────
  const raGr = calculateGrains(dbInF, rhIn, elevation);
  const ra = computeStatePoint(dbInF, raGr, elevation);

  // ── 4. Mixed air (RA + FA blend by CFM fraction) ───────────────────────────
  const totalCFM = Math.max(1, supplyAir);
  const faCFM = Math.min(freshAirCFM, totalCFM);
  const raCFM = Math.max(0, totalCFM - faCFM);

  const maDB = (raCFM * dbInF + faCFM * ambDB) / totalCFM;
  const maGr = (raCFM * raGr + faCFM * ambGr) / totalCFM;
  const ma = computeStatePoint(maDB, maGr, elevation);

  // ── 5 + 6: Season-aware coil leaving and supply air ───────────────────────
  let cl: AirStatePoint;
  let sa: AirStatePoint;
  let shr: number;
  let contactFactor: number;

  if (season === 'winter') {
    // Winter heating mode — cooling coil is OFF.
    // CL = RA: coil passes air through unchanged (no dehumidification).
    // SA = RA: supply air = room setpoint, maintained by heating coil.
    cl = { ...ra };
    sa = { ...ra };

    // shr = 1.0: sensible-only in heating mode (no latent exchange at coil).
    shr = 1.0;

    // contactFactor = 1.0: bypass concept does not apply when the cooling
    // coil is off. Setting (1 - bf) in winter would imply 10% of air
    // bypasses a coil that is not operating — physically meaningless.
    contactFactor = 1.0;
  } else {
    // Cooling mode: summer and monsoon
    const grADP = calculateGrains(adpF, 100, elevation);
    const clDB = adpF;
    const clGr = grADP;
    const clEnth = calculateEnthalpy(clDB, clGr);
    cl = {
      db: clDB.toFixed(1),
      wb: clDB.toFixed(1), // WB = DB at saturation
      gr: clGr.toFixed(1),
      enth: clEnth.toFixed(2),
      rh: '100.0',
      db_num: clDB,
      wb_num: clDB,
      gr_num: clGr,
      enth_num: clEnth,
      rh_num: 100,
    };

    // Supply air: ADP-bypass blend (ASHRAE HOF Ch.18)
// Bypass fraction at coil inlet = mixed air conditions (ASHRAE HOF Ch.18).
    // For a recirculating AHU the difference vs RA is small (bf × ΔTMA-RA).
    // For a 100% OA / DOAS system: MA = OA and the bypass grains error is
    // bf × (raGr − ambGr), which can be 4+ gr/lb at monsoon conditions.
    const saDB = clDB * (1 - bf) + maDB * bf;
    const saGr = clGr * (1 - bf) + maGr * bf;
    sa = computeStatePoint(saDB, saGr, elevation);

    // Coil SHR — the COIL process runs from the coil ENTERING state (mixed air) to the
    // leaving state (SA). v2.2: was RA → SA, which is the room line and equals the
    // coil line only with 0% outdoor air (100% OA: reported 0.90, true coil SHR 0.38).
    // Moist-air Cp = 0.240 + 0.444×W at the entering humidity makes the split exact:
    //   Δh = (0.240 + 0.444·W_ma)·(t_ma − t_sa) + (W_ma − W_sa)·(1061 + 0.444·t_sa)
    const cpMoist = 0.240 + 0.444 * (maGr / 7000);
    const enthDiff = ma.enth_num - sa.enth_num;
    const sensDiff = cpMoist * (maDB - saDB);
    shr = enthDiff > 0 ? Math.min(1, Math.max(0, sensDiff / enthDiff)) : 1.0;

    contactFactor = 1 - bf;
  }

  return {
    amb,
    fa,
    ra,
    ma,
    cl,
    sa,
    sensibleHeatRatio: shr.toFixed(3),
    contactFactor: contactFactor.toFixed(3),
  };
};

// ── All-seasons wrapper ───────────────────────────────────────────────────────

/**
 * calculateAllSeasonStatePoints
 *
 * Runs calculatePsychroStatePoints() for all three seasons.
 *  * coil_shr and coil_contactFactor are derived from the coilDesignSeason
 * (defaults to 'summer'). Callers should pass peakCoolingSeason so the
 * displayed SHR matches the actual coil design condition — for humid-climate
 * rooms this may be monsoon, not summer.

 */
export const calculateAllSeasonStatePoints = (
  climate: ClimateState | undefined | null,
  dbInF: number,
  rhIn: number,
  adpF: number,
  bf: number,
  freshAirCFM: number,
  supplyAir: number,
  elevation: number = 0,
  coilDesignSeason: Season = 'summer'
): AllSeasonsStateResult => {
  const SEASONS: Season[] = ['summer', 'monsoon', 'winter'];
  const fields: Record<string, string | number> = {};

  SEASONS.forEach((season) => {
    const pts = calculatePsychroStatePoints(
      climate,
      season,
      dbInF,
      rhIn,
      adpF,
      bf,
      freshAirCFM,
      supplyAir,
      elevation
    );

    fields[`amb_db_${season}`] = pts.amb.db;
    fields[`amb_wb_${season}`] = pts.amb.wb;
    fields[`amb_gr_${season}`] = pts.amb.gr;
    fields[`amb_enth_${season}`] = pts.amb.enth;

    fields[`fa_db_${season}`] = pts.fa.db;
    fields[`fa_wb_${season}`] = pts.fa.wb;
    fields[`fa_gr_${season}`] = pts.fa.gr;
    fields[`fa_enth_${season}`] = pts.fa.enth;

    fields[`ra_db_${season}`] = pts.ra.db;
    fields[`ra_wb_${season}`] = pts.ra.wb;
    fields[`ra_gr_${season}`] = pts.ra.gr;

    fields[`ma_db_${season}`] = pts.ma.db;
    fields[`ma_wb_${season}`] = pts.ma.wb;
    fields[`ma_gr_${season}`] = pts.ma.gr;
    fields[`ma_enth_${season}`] = pts.ma.enth;

    fields[`coilLeave_db_${season}`] = pts.cl.db;
    fields[`coilLeave_wb_${season}`] = pts.cl.wb;
    fields[`coilLeave_gr_${season}`] = pts.cl.gr;
    fields[`coilLeave_enth_${season}`] = pts.cl.enth;

    fields[`sa_db_${season}`] = pts.sa.db;
    fields[`sa_wb_${season}`] = pts.sa.wb;
    fields[`sa_gr_${season}`] = pts.sa.gr;
    fields[`sa_enth_${season}`] = pts.sa.enth;

    if (season === coilDesignSeason) {
      fields['coil_shr']           = parseFloat(pts.sensibleHeatRatio);  // number — P1-PSP-01
      fields['coil_contactFactor'] = parseFloat(pts.contactFactor);      // number — P1-PSP-01
    }
  });

  return fields;
};