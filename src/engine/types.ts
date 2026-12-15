// Domain types for the scheduling engine.
// The engine is PURE and DETERMINISTIC: no Date.now(), no Math.random(), no locale.
// All time-relative facts (weekday, holidays, carryover) are passed in as data.

export type DoctorId = string;

/** 0 = Monday … 6 = Sunday (ISO-ish, Monday-first to match French planning). */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/** One calendar day inside a generated month. `day` is 1-based. */
export interface CalendarDay {
  day: number;
  weekday: Weekday;
  isWeekend: boolean; // Saturday or Sunday — used by planning.ts/UI for the regular weekly grid
  isHoliday: boolean;
  /** Pénibilité weight for an on-call (garde) that day. */
  penibility: number;
}

export interface GardeWeights {
  /** Penibility per weekday (index 0 = Monday … 6 = Sunday). Calibrable. */
  perWeekday: [number, number, number, number, number, number, number];
  /** Holidays are treated at least as heavy as this. */
  holiday: number;
  /** Penalty per doctor lacking a weekend garde in the month (soft). */
  weekendDeficit: number;
  /** Reward (negative cost) for honoring an explicit "garde svp" wish. */
  wishHonored: number;
}

export const DEFAULT_WEIGHTS: GardeWeights = {
  perWeekday: [1, 1, 1, 2, 3, 3, 3], // Mon-Wed=1, Thu=2, Fri/Sat/Sun=3
  holiday: 3,
  weekendDeficit: 4,
  wishHonored: 0.5,
};

export interface GardeInput {
  year: number;
  month: number; // 1-12
  doctors: DoctorId[];
  /** Days (1-based) that are public holidays. */
  holidays?: number[];
  /** Per doctor: set of days (1-based) where a garde is forbidden (congé, indispo garde, nouveau, absent). */
  gardeBlocked?: Record<DoctorId, number[]>;
  /** Per doctor: cumulative garde COUNT from previous months (count fairness across months). */
  carryCount?: Record<DoctorId, number>;
  /** Per doctor: WORKED-day count of the previous published month. Turns the carry into a
   * RATIO (gardes/jours travaillés) so a doctor with few gardes because they were absent is
   * not wrongly "caught up". The resulting correction is bounded to ±1 garde (spec §1.3). */
  carryWorked?: Record<DoctorId, number>;
  /** Per doctor: cumulative "heavy" (Thu→Sun) garde count from previous months. */
  carryHeavy?: Record<DoctorId, number>;
  /** Per doctor: cumulative weekend (Fri/Sat/Sun) garde count from previous months (WE rotation). */
  carryWeekend?: Record<DoctorId, number>;
  /** Per doctor: days (1-based) the doctor explicitly WISHES a garde (garde svp). */
  wishes?: Record<DoctorId, number[]>;
  /** Per doctor: semaines complètes travaillées (chaque semaine = jours lun→dim, 1-based) où
   * UNE garde est attendue (spec §1.3 « une garde par semaine travaillée »). Le solveur et la
   * recherche locale pénalisent chaque semaine attendue sans garde ; les manques restants
   * ressortent en anomalies côté planning. */
  weeklyExpected?: Record<DoctorId, number[][]>;
  /** Per doctor: full-time-equivalent fraction (0-1). Part-timers get proportionally fewer gardes. Default 1. */
  fte?: Record<DoctorId, number>;
  /** Médecins présents ≥ 8 jours ouvrés dans le mois : au moins 2 gardes chacun (souple —
   * si les disponibilités l'empêchent, on fait le maximum et on avertit l'admin). Allège
   * mécaniquement ceux qui ont le plus de gardes et de week-ends. */
  minTwo?: DoctorId[];
  /** Doctors that must ALWAYS be G2 (never G1) when on garde — e.g. the acupuncture doctor. */
  forceG2?: DoctorId[];
  /** Par médecin : jours (1-based) où, s'il est de garde, il ne peut être QUE G1 (jour de P
   * accepté : la G2 est interdite, la G1 permise → P+G1). Deux médecins « G1 seulement » ne sont
   * jamais de garde le même jour. */
  g1Only?: Record<DoctorId, number[]>;
  /** Règle pédiatre (règle STRICTE, jamais relâchée) : médecins cochés « Ped » ce mois-ci.
   * Quand la liste est fournie (même vide), chaque garde (paire G1+G2 d'un jour) compte AU PLUS
   * UN non-pédiatre. Si aucune répartition ne le permet, le résultat est `infeasible` avec la
   * garde (date) en cause — jamais un planning qui contourne la règle. Absent = règle inactive. */
  pediatres?: DoctorId[];
  /** Mode d'équité du COMPTAGE (spec 2026-10-21). `'carry'` (défaut) = rattrapage historique
   * sur le dernier mois publié (±1, cibles arrondies). `'solde'` = cibles ENTIÈRES floor/ceil
   * de la part (écart ≤ 1 à poids égal) ; le `solde` décide qui reçoit les cibles hautes. */
  equityMode?: 'carry' | 'solde';
  /** Par médecin : solde cumulé (gardes faites − dues) depuis l'ancrage — négatif = en retard.
   * Utilisé seulement en mode `'solde'`. Absent = 0 (neutre). */
  solde?: Record<DoctorId, number>;
  weights?: Partial<GardeWeights>;
  /** Solver time budget per month (seconds). Default 6. */
  timeLimitSec?: number;
  /** Relative MIP gap tolerance for early stop. Default 0.03. */
  mipGap?: number;
}

/** One garde assignment: doctor `id` is on garde of `role` on `day`. */
export interface GardeAssignment {
  day: number;
  role: 'G1' | 'G2';
  doctorId: DoctorId;
  /** Human-readable explanation feeding the trust layer ("pourquoi cette garde"). */
  reason: string;
}

export interface EquityReport {
  /** Garde count per doctor THIS month. */
  count: Record<DoctorId, number>;
  /** Weekend (Fri/Sat/Sun) gardes per doctor this month — Friday counts toward equity even
   * though `CalendarDay.isWeekend` (Sat/Sun only) does not. */
  weekendCount: Record<DoctorId, number>;
  /** "Heavy" (Thu→Sun) gardes per doctor this month. */
  heavyCount: Record<DoctorId, number>;
  /** Cumulative garde count (carry + this month) — feeds next month's carryCount. */
  cumulativeCount: Record<DoctorId, number>;
  /** Cumulative heavy count (carry + this month) — feeds next month's carryHeavy. */
  cumulativeHeavy: Record<DoctorId, number>;
  /** Cumulative weekend (Fri/Sat/Sun) garde count (carry + this month) — feeds next month's carryWeekend. */
  cumulativeWeekend: Record<DoctorId, number>;
  /** Max - min cumulative garde count across doctors — headline fairness metric (lower = fairer). */
  spread: number;
}

export type GardeResult =
  | {
      status: 'feasible';
      assignments: GardeAssignment[];
      equity: EquityReport;
      /** Non-blocking issues the admin must see (G+ non honorables, jours surchargés…). */
      warnings: string[];
    }
  | {
      status: 'infeasible';
      day: number;
      reason: string;
      /** Doctors that were eligible that day (the minimal conflict hint). */
      eligible: DoctorId[];
    };
