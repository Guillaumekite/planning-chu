// Phase B — full monthly planning. Builds on the garde skeleton (Phase A) and assigns the
// OTHER daily posts to every present doctor, using the acronyms from the service guide.
//
// Posts (acronyms from the Word guide):
//   G1, G2 = gardes (Phase A) · RS = repos de sécurité (lendemain de garde)
//   U  = universitaire (médecins universitaires, au prorata de leur ratio fac)
//   Ped = pédiatrie (lun/mer/jeu/ven) · MM/MS = maternité (seulement quand le médecin acupuncture
//   est de garde ET ≥ 12 travaillants) · CD = consultation douleur (profil douleur, capacité)
//   BM = bloc matin (2/jour, 3 si ≥ 10 travaillants) · S = service · CS1/CS2 = consultations
//   (les deux si ≥ 9 travaillants, un seul alterné à 8) · HC = hors clinique
//   P = présence (profils « P », par jour) · IRM = imagerie (profils « IRM », chaque mardi sauf
//   le dernier mardi du mois) — P se cumule à une garde (P+G1/P+G2) ; IRM seulement à une G1
//   CA = congé · '' = repos (week-end/férié, jour off TP, ou récup)
//   « Travaillants » = présents réels du jour (ni congé, ni TP off, ni récup, ni U) — jamais le
//   nombre de médecins simplement cochés sur le roster.
//
// Staff (mar/ven aprem), biblio (mar matin), réunion (mer) ne sont PAS des postes : ce sont des
// moments de journée → affichés comme repères, jamais comme une affectation.

import { solveGardes } from './gardes';
import { buildMonth } from './calendar';
import {
  DEFAULT_WEIGHTS,
  type DoctorId,
  type GardeInput,
  type CalendarDay,
  type EquityReport,
} from './types';

// Day states a doctor can declare:
//   dispo         — available (can do gardes and posts)
//   souhait_garde — available, and WISHES a garde that day (soft preference)
//   no_garde      — works that day (gets a post) but must NOT be on garde
//   conge         — leave request (not present); validation handled by the admin
export type Availability = 'dispo' | 'souhait_garde' | 'no_garde' | 'conge';

const GARDEABLE = (a: Availability) => a === 'dispo' || a === 'souhait_garde';
const PRESENT = (a: Availability) => a === 'dispo' || a === 'souhait_garde' || a === 'no_garde';

export interface DoctorProfile {
  universitaire?: boolean;
  /** % of time spent at university (0-100). U posts ≈ this fraction of working days. */
  universityRatio?: number;
  /** Full-time-equivalent fraction (0-1). Part-timers get proportionally fewer gardes. Default 1. */
  fte?: number;
  /** Legacy single acupuncture flag — equivalent to acuLundi + acuMercredi together. */
  acupuncture?: boolean;
  /** ACU on Mondays when present (Dr Dzierzek). */
  acuLundi?: boolean;
  /** ACU on Wednesdays (moved to Thursday when on garde Tuesday). */
  acuMercredi?: boolean;
  /** Consultation douleur (CD) weight: 0 = not eligible (default), 1 = simple, 2 = double (Esbuy). */
  douleurPoids?: number;
  /** "Jamais G1" : never the G1 role, only G2 (Dr Dzierzek — back problems). Independent of
   * acupuncture, even though today the same person carries both flags. */
  forceG2?: boolean;
  /** "Pas de S" : never assigned the S post. */
  noS?: boolean;
  /** "Jamais HC" : never assigned the HC post (Dr Dzierzek). */
  noHC?: boolean;
  /** Eligible for the P (présence) post — assigned only when ≥ 12 travaillants. */
  presence?: boolean;
  /** Eligible for the IRM post — one holder every Tuesday except the last Tuesday of the month. */
  irm?: boolean;
}

export interface PlanningInput {
  year: number;
  month: number;
  doctors: DoctorId[];
  availability?: Record<DoctorId, Record<number, Availability>>;
  profiles?: Record<DoctorId, DoctorProfile>;
  holidays?: number[];
  wishes?: Record<DoctorId, number[]>;
  /** Whether ACU (acupuncture) scheduling is active for this planning. Default true. */
  acupuncture?: boolean;
  /**
   * Per universitaire doctor: days (1-based) they DECLARED as university-constraint days ("Univ").
   * When a doctor has ≥1 declared day, those exact weekdays become their U days (no auto %-fill).
   * When empty/absent, U days are auto-placed by universityRatio as before.
   */
  univConstraints?: Record<DoctorId, number[]>;
  /** Cross-month garde equity: the previous published month's counters (count / heavy / weekend)
   * per doctor. A doctor overloaded last month is relieved this month. */
  carryCount?: Record<DoctorId, number>;
  carryHeavy?: Record<DoctorId, number>;
  carryWeekend?: Record<DoctorId, number>;
  /** Jours travaillés du mois publié précédent par médecin — transforme le carry en RATIO
   * gardes/jours travaillés, correction bornée à ±1 garde (spec §1.3). */
  carryWorked?: Record<DoctorId, number>;
  /** Médecins de garde le dernier jour du mois calendaire JUSTE précédent (déjà publié).
   * Reçoivent un RS le 1er du mois, et sont bloqués de garde le 1 et le 2 (règle de repos
   * inter-mois : garde le dernier jour → RS le 1er → 2 encore interdit → 1re garde possible le 3).
   * Renseigné par la route uniquement à partir de juillet 2026 et si le mois précédent est contigu. */
  carryGardeLastDay?: DoctorId[];
  /**
   * Par médecin à temps partiel : jours de semaine (1-based) DÉCLARÉS comme NON souhaités
   * travaillés ("TP" = jour off préféré). Ces jours sont forcés off ; le reste du quota d'absence
   * (1 − ratio) est complété automatiquement. Un G+ le même jour gagne (jour travaillé). Si plus
   * de jours off sont déclarés que le quota, seuls `quota` sont honorés (répartis) et un
   * avertissement est émis dans `warnings`.
   */
  tpPreferred?: Record<DoctorId, number[]>;
  /**
   * Par médecin : jours (1-based) de P (présence) DEMANDÉS par le médecin et ACCEPTÉS par l'admin.
   * Posés d'office (lun→ven ouvrés, sans condition d'effectif) : le jour est travaillé (gagne sur
   * un jour off TP et sur la récup), la G2 y est interdite mais la G1 permise (→ P+G1 + BM-BS).
   * Le repos de sécurité prime : garde la veille ⇒ RS ce jour-là (avertissement). Un médecin qui
   * a au moins un P accepté dans le mois ne reçoit plus aucun P automatique, et un jour qui a déjà
   * un P accepté ne reçoit pas de P automatique en plus.
   */
  presenceAccepted?: Record<DoctorId, number[]>;
  /** Règle pédiatre (stricte) : médecins cochés « Ped ». Fournie (même vide) ⇒ au plus UN
   * non-pédiatre par garde (G1+G2 du jour) ; sinon le mois est `infeasible` avec la garde en
   * cause. Absente ⇒ règle inactive (voir GardeInput.pediatres). */
  pediatres?: DoctorId[];
  /** Mode d'équité du comptage des gardes (voir GardeInput) : 'carry' (défaut) ou 'solde'. */
  equityMode?: 'carry' | 'solde';
  /** Solde cumulé par médecin depuis l'ancrage (mode 'solde' uniquement). */
  solde?: Record<DoctorId, number>;
}

export type PlanningResult =
  | {
      status: 'feasible';
      days: CalendarDay[];
      grid: Record<DoctorId, Record<number, string>>;
      gardeEquity: EquityReport;
      /** Non-blocking issues the admin must review (G+ non honorés, ACU non posé, profil manquant…). */
      warnings: string[];
    }
  | { status: 'infeasible'; day: number; reason: string; eligible: DoctorId[] };

const PED_DAYS = new Set([0, 2, 3, 4]); // Mon, Wed, Thu, Fri (weekday index, Monday=0)

function avail(input: PlanningInput, doc: DoctorId, day: number): Availability {
  return input.availability?.[doc]?.[day] ?? 'dispo';
}

/** Pick k items evenly spread from a sorted list (deterministic). */
function pickEven<T>(items: T[], k: number): T[] {
  if (k <= 0) return [];
  if (k >= items.length) return [...items];
  const res: T[] = [];
  const step = items.length / k;
  for (let i = 0; i < k; i++) res.push(items[Math.floor(i * step + step / 2)]);
  return res;
}

/**
 * Choisit `k` jours U automatiques parmi `candidates` : priorité aux jours à fort effectif
 * (ceux qui partiraient en HC — spec §2), à effectif égal répartis régulièrement dans le mois.
 * Refuse tout jour où le retrait du médecin ferait tomber les travaillants sous 9 : le cœur
 * de 8 postes (G1, G2, 2 RS, 2 blocs, S, CS) doit survivre au départ à la fac.
 */
function pickUnivDays(candidates: number[], k: number, headcount: (day: number) => number): number[] {
  if (k <= 0) return [];
  const ok = candidates.filter((d) => headcount(d) >= 9);
  const byCount = new Map<number, number[]>();
  for (const d of ok) {
    const h = headcount(d);
    if (!byCount.has(h)) byCount.set(h, []);
    byCount.get(h)!.push(d);
  }
  const chosen: number[] = [];
  for (const h of [...byCount.keys()].sort((a, b) => b - a)) {
    if (chosen.length >= k) break;
    const group = byCount.get(h)!.sort((a, b) => a - b);
    const need = k - chosen.length;
    chosen.push(...(group.length <= need ? group : pickEven(group, need)));
  }
  return chosen.sort((a, b) => a - b);
}

/**
 * Part-time off days (TP). A doctor at ratio r works ~r of their available weekdays, with a
 * weekly alternation (50% → 3 days then 2 days; 70% → 4 then 3) via a running credit. The
 * non-working weekdays are returned as the TP set.
 */
function computeTpDays(
  days: CalendarDay[],
  isAvailWeekday: (day: number) => boolean,
  ratio: number,
  forcedOff: Set<number>,
  forcedWork: Set<number>,
): Set<number> {
  const byWeek = new Map<number, number[]>();
  for (const cd of days) {
    if (cd.isWeekend || cd.isHoliday || !isAvailWeekday(cd.day)) continue;
    const weekId = cd.day - cd.weekday; // day-number of that week's Monday (unique per week)
    if (!byWeek.has(weekId)) byWeek.set(weekId, []);
    byWeek.get(weekId)!.push(cd.day);
  }
  const tp = new Set<number>();
  let credit = 0;
  for (const weekId of [...byWeek.keys()].sort((a, b) => a - b)) {
    const group = byWeek.get(weekId)!.sort((a, b) => a - b);
    credit += ratio * group.length;
    let work = Math.floor(credit + 0.5);
    work = Math.max(0, Math.min(group.length, work));
    // Declared OFF days (forcedOff) are NEVER worked; G+ days (forcedWork) are ALWAYS worked.
    // The rest of the weekly work target is auto-filled (evenly spread). Any weekly imbalance
    // (a week loaded with off wishes or G+) drifts the credit → compensated on later weeks,
    // keeping the month close to the ratio.
    const working = new Set(group.filter((d) => forcedWork.has(d)));
    if (working.size < work) {
      const remaining = group.filter((d) => !working.has(d) && !forcedOff.has(d));
      for (const d of pickEven(remaining, work - working.size)) working.add(d);
    }
    credit -= working.size;
    for (const day of group) if (!working.has(day)) tp.add(day);
  }
  return tp;
}

export async function solvePlanning(input: PlanningInput): Promise<PlanningResult> {
  const days = buildMonth(input.year, input.month, DEFAULT_WEIGHTS, input.holidays ?? []);
  const doctors = input.doctors;

  // Médecins de garde le dernier jour du mois précédent : leur RS tombe le 1er de ce mois, et la
  // règle de repos leur interdit une garde le 1 comme le 2 (même mécanisme que la « veille de jour
  // Univ »). Filtré au roster de ce mois (un médecin parti n'a plus rien à reporter).
  const carriedRS = new Set((input.carryGardeLastDay ?? []).filter((d) => doctors.includes(d)));

  const fte: Record<DoctorId, number> = {};
  for (const doc of doctors) fte[doc] = input.profiles?.[doc]?.fte ?? 1;

  // P acceptés (demandes validées par l'admin) : seulement lun→ven ouvrés et jours de présence
  // (un congé gagne). Hors de ça, la demande est ignorée sans bruit (la saisie l'interdit déjà).
  const pAccepted: Record<DoctorId, Set<number>> = {};
  {
    const workdays = new Set(days.filter((cd) => !cd.isWeekend && !cd.isHoliday).map((cd) => cd.day));
    for (const doc of doctors) {
      pAccepted[doc] = new Set(
        (input.presenceAccepted?.[doc] ?? []).filter((d) => workdays.has(d) && PRESENT(avail(input, doc, d))),
      );
    }
  }
  const pAcceptedDays = new Set(doctors.flatMap((doc) => [...pAccepted[doc]]));

  // Consultation douleur (CD) eligibility & weight per doctor: 0 = not eligible, 1 = simple, 2 = double.
  const douleurPoids: Record<DoctorId, number> = {};
  for (const doc of doctors) douleurPoids[doc] = input.profiles?.[doc]?.douleurPoids ?? 0;

  // Part-time off days (TP): part-timers don't work every day — ~fte of their present weekdays,
  // in a 3/2-style weekly alternation. Days DECLARED "TP" (input.tpPreferred) are days the doctor
  // does NOT want to work: they are forced off, and the remaining off quota is auto-filled. A G+
  // (souhait_garde) day stays forced WORKING (a garde wish implies presence) — the UI forbids
  // TP+G+ on the same day, and if stale data still carries both, G+ wins. When more off days are
  // declared than the ratio allows, only the quota is honored (evenly spread) and the admin is
  // warned. Off days get no post and look like any day off.
  const tpPreferred = input.tpPreferred ?? {};
  const tpWarnings: string[] = [];
  const tpDays: Record<DoctorId, Set<number>> = {};
  for (const doc of doctors) {
    if (fte[doc] >= 1) { tpDays[doc] = new Set(); continue; }
    const pref = new Set(tpPreferred[doc] ?? []);
    const declaredOff: number[] = [];
    const forcedWork = new Set<number>();
    let availWeekdays = 0;
    for (const cd of days) {
      if (cd.isWeekend || cd.isHoliday || !PRESENT(avail(input, doc, cd.day))) continue;
      availWeekdays++;
      if (avail(input, doc, cd.day) === 'souhait_garde') forcedWork.add(cd.day); // G+ ⇒ travaillé
      else if (pAccepted[doc].has(cd.day)) forcedWork.add(cd.day); // P accepté ⇒ travaillé
      else if (pref.has(cd.day)) declaredOff.push(cd.day);
    }
    const offQuota = availWeekdays - Math.round(fte[doc] * availWeekdays);
    let forcedOff = new Set(declaredOff);
    if (declaredOff.length > offQuota) {
      forcedOff = new Set(pickEven(declaredOff, offQuota));
      tpWarnings.push(
        `${doc} (TP ${Math.round(fte[doc] * 100)} %) : ${declaredOff.length} jours off souhaités ` +
          `pour un quota d'absence de ${offQuota} — seuls ${forcedOff.size} sont honorés (répartis).`,
      );
    }
    tpDays[doc] = computeTpDays(days, (day) => PRESENT(avail(input, doc, day)), fte[doc], forcedOff, forcedWork);
  }

  // Plancher d'effectif (spec §1.1) : moins de 6 présents (hors congé, hors jour off TP) un
  // jour ouvré ⇒ génération IMPOSSIBLE. On ne relâche aucune règle en dessous de ce plancher —
  // l'admin voit précisément quels jours bloquent et ajuste congés/roster.
  const understaffed = days
    .filter((cd) => !cd.isWeekend && !cd.isHoliday)
    .filter((cd) => doctors.filter((doc) => PRESENT(avail(input, doc, cd.day)) && !tpDays[doc].has(cd.day)).length < 6)
    .map((cd) => cd.day);
  if (understaffed.length) {
    const first = understaffed[0];
    return {
      status: 'infeasible',
      day: first,
      reason:
        `Effectif insuffisant : moins de 6 présents le(s) jour(s) ${understaffed.join(', ')} — ` +
        `planning impossible (congés/indisponibilités à revoir sur ces jours).`,
      eligible: doctors.filter((doc) => PRESENT(avail(input, doc, first)) && !tpDays[doc].has(first)),
    };
  }

  // Wishes (souhait_garde) feed the garde optimiser's soft preference.
  const wishes: Record<DoctorId, number[]> = { ...(input.wishes ?? {}) };
  for (const doc of doctors) {
    const wd = days.filter((cd) => avail(input, doc, cd.day) === 'souhait_garde').map((cd) => cd.day);
    if (wd.length) wishes[doc] = [...new Set([...(wishes[doc] ?? []), ...wd])];
  }

  // Acupuncture split by day: "Acu lundi" and "Acu mercredi" checkboxes; the legacy single
  // `acupuncture` flag counts as both. The union (`acuDocs`) drives the shared acu rules:
  // ACU+G2 evening gardes, MM/MS maternity trigger, and the récup exemption.
  const legacyAcu = (doc: DoctorId) => !!input.profiles?.[doc]?.acupuncture;
  const acuLundi = new Set(doctors.filter((doc) => input.profiles?.[doc]?.acuLundi || legacyAcu(doc)));
  const acuMercredi = new Set(doctors.filter((doc) => input.profiles?.[doc]?.acuMercredi || legacyAcu(doc)));
  const acuDocs = new Set([...acuLundi, ...acuMercredi]);
  // "Jamais G1" — doctors who NEVER take the G1 role (Dzierzek: back problems). Independent flag,
  // plus the acupuncture doctors (their evening-G2-after-ACU rule still requires G2-only).
  const neverG1 = new Set(doctors.filter((doc) => input.profiles?.[doc]?.forceG2 || acuDocs.has(doc)));
  // "Pas de S", "Jamais HC" and "P" (présence) eligibility.
  const noS = new Set(doctors.filter((doc) => input.profiles?.[doc]?.noS));
  const noHC = new Set(doctors.filter((doc) => input.profiles?.[doc]?.noHC));
  const presenceDocs = new Set(doctors.filter((doc) => input.profiles?.[doc]?.presence));
  const irmDocs = new Set(doctors.filter((doc) => input.profiles?.[doc]?.irm));
  // Poste IRM : tous les mardis SAUF le dernier mardi (calendaire) du mois. Le dernier mardi est
  // exclu même s'il tombe un jour férié (on raisonne sur le calendrier, pas sur les jours ouvrés).
  const irmDays = new Set<number>();
  {
    const tuesdays = days.filter((cd) => cd.weekday === 1).map((cd) => cd.day);
    for (const day of tuesdays.slice(0, -1)) irmDays.add(day);
  }

  // University-constraint days ("Univ") the doctor declared themselves. Honored only for universitaire
  // doctors and only on weekdays (university is a weekday activity). A doctor with ≥1 declared day gets
  // those EXACT days as U days; otherwise U is auto-placed by ratio (Pass 2).
  const weekdaySet = new Set(days.filter((cd) => !cd.isWeekend && !cd.isHoliday).map((cd) => cd.day));
  const univDays: Record<DoctorId, Set<number>> = {};
  for (const doc of doctors) {
    const declared = input.profiles?.[doc]?.universitaire ? (input.univConstraints?.[doc] ?? []) : [];
    univDays[doc] = new Set(declared.filter((d) => weekdaySet.has(d)));
  }

  // A garde is blocked unless the doctor is garde-available that day (and not on a TP day).
  const gardeBlocked: Record<DoctorId, number[]> = {};
  for (const doc of doctors) {
    const blocked: number[] = [];
    for (const cd of days) if (!GARDEABLE(avail(input, doc, cd.day)) || tpDays[doc].has(cd.day)) blocked.push(cd.day);
    // Being at university on day D forbids a garde the day BEFORE: its RS (D) would clash with the fac.
    for (const d of univDays[doc]) if (d - 1 >= 1) blocked.push(d - 1);
    // Garde le dernier jour du mois précédent → RS le 1er, 2 encore en repos : garde interdite le 1 et 2.
    if (carriedRS.has(doc)) blocked.push(1, 2);
    // P accepté = G2 interdite ; un médecin « Jamais G1 » ne peut donc pas être de garde ce jour-là.
    if (neverG1.has(doc)) for (const d of pAccepted[doc]) blocked.push(d);
    if (blocked.length) gardeBlocked[doc] = [...new Set(blocked)];
  }

  // Garde fairness weight = part-time fraction × availability fraction — where the availability
  // fraction EXCLUDES the part-time off days (the fte factor already covers those; counting them
  // twice used to give a 50% doctor only ~32% of a full-timer's gardes instead of 50%).
  const totalDays = days.length;
  const gardeWeight: Record<DoctorId, number> = {};
  for (const doc of doctors) {
    const nonTpBlocked = new Set<number>();
    for (const cd of days) if (!GARDEABLE(avail(input, doc, cd.day))) nonTpBlocked.add(cd.day);
    for (const d of univDays[doc]) if (d - 1 >= 1) nonTpBlocked.add(d - 1);
    // Les 2 jours de repos inter-mois réduisent aussi la cible de gardes (comme la veille de jour Univ).
    if (carriedRS.has(doc)) { nonTpBlocked.add(1); nonTpBlocked.add(2); }
    if (neverG1.has(doc)) for (const d of pAccepted[doc]) nonTpBlocked.add(d);
    gardeWeight[doc] = fte[doc] * ((totalDays - nonTpBlocked.size) / totalDays);
  }

  // Minimum 2 gardes : tout médecin présent ≥ 8 jours ouvrés (hors congé, hors jour off TP)
  // doit recevoir au moins 2 gardes — cela allège mécaniquement les plus chargés (gardes et
  // week-ends). Exempté s'il n'a pas au moins 2 jours gardables (ex. G− partout) ; si le
  // solveur ne peut pas faire 2, il fait le maximum et avertit l'admin.
  const minTwo = doctors.filter((doc) => {
    const presenceWeekdays = days.filter(
      (cd) => !cd.isWeekend && !cd.isHoliday && PRESENT(avail(input, doc, cd.day)) && !tpDays[doc].has(cd.day),
    ).length;
    if (presenceWeekdays < 8) return false;
    return days.length - (gardeBlocked[doc]?.length ?? 0) >= 2;
  });

  // « Une garde par semaine » généralisée (accord du 13/08) : toute semaine calendaire lun→dim
  // où le médecin a AU MOINS 3 JOURS GARDABLES attend une garde — en ne comptant que les jours
  // appartenant au mois (les semaines de bord comptent avec leurs seuls jours dans le mois).
  // Jour gardable = ni congé, ni jour off TP, ni G−, ni autre blocage (veille d'Univ, RS
  // inter-mois). Temps partiels exemptés : leur équité reste pro-rata (cible FTE), une attente
  // hebdomadaire stricte les pousserait au niveau d'un temps plein. Sert au solveur (couverture
  // pénalisée) puis aux anomalies du bandeau admin.
  const weeklyExpected: Record<DoctorId, number[][]> = {};
  {
    const weekSegments = new Map<number, number[]>();
    for (const cd of days) {
      const weekId = cd.day - cd.weekday; // jour-numéro du lundi de la semaine (≤ 0 en bord de mois)
      if (!weekSegments.has(weekId)) weekSegments.set(weekId, []);
      weekSegments.get(weekId)!.push(cd.day);
    }
    for (const doc of doctors) {
      if (fte[doc] < 1) continue; // TP : pas d'attente hebdomadaire stricte
      const blockedSet = new Set(gardeBlocked[doc] ?? []);
      for (const weekId of [...weekSegments.keys()].sort((a, b) => a - b)) {
        const week = weekSegments.get(weekId)!;
        if (week.filter((d) => !blockedSet.has(d)).length < 3) continue;
        (weeklyExpected[doc] ??= []).push(week);
      }
    }
  }

  const gardeInput: GardeInput = {
    year: input.year, month: input.month, doctors,
    gardeBlocked, holidays: input.holidays, wishes, fte: gardeWeight, weeklyExpected, minTwo,
    // Cross-month equity: last published month's counters relieve whoever was overloaded.
    carryCount: input.carryCount, carryHeavy: input.carryHeavy, carryWeekend: input.carryWeekend,
    carryWorked: input.carryWorked,
    // "Jamais G1" doctors (Dzierzek) + acupuncture doctors are ALWAYS G2 — role balancer rule.
    forceG2: [...neverG1],
    // Jours de P accepté : s'il est de garde, ce médecin ne peut être que G1 (→ P+G1).
    g1Only: Object.fromEntries(doctors.filter((doc) => pAccepted[doc].size).map((doc) => [doc, [...pAccepted[doc]]])),
    // Règle pédiatre : au plus 1 non-pédiatre par garde (stricte, jamais relâchée).
    pediatres: input.pediatres,
    // Équité V2 (solde) : transmis tels quels — le moteur reste pur, la route calcule le solde.
    equityMode: input.equityMode,
    solde: input.solde,
  };
  const gardes = await solveGardes(gardeInput);
  if (gardes.status === 'infeasible') return gardes;
  const warnings = [...gardes.warnings];
  warnings.push(...tpWarnings);

  const gardeByDay: Record<number, { G1?: DoctorId; G2?: DoctorId }> = {};
  for (const a of gardes.assignments) (gardeByDay[a.day] ??= {})[a.role] = a.doctorId;

  // Anomalies hebdomadaires (spec §1.3) : toute semaine attendue restée sans garde est écrite
  // à l'admin dans le bandeau — le solveur fait le maximum (14 gardes/semaine seulement), les
  // manques doivent se voir et tourner d'un mois à l'autre, jamais passer sous silence.
  const onGarde = (doc: DoctorId, day: number) => gardeByDay[day]?.G1 === doc || gardeByDay[day]?.G2 === doc;
  for (const doc of doctors) {
    for (const week of weeklyExpected[doc] ?? []) {
      if (week.some((d) => onGarde(doc, d))) continue;
      warnings.push(`Anomalie : ${doc} a au moins 3 jours gardables la semaine du ${week[0]} au ${week[week.length - 1]} mais reste sans garde.`);
    }
  }

  const acuOn = input.acupuncture !== false; // acupuncture scheduling active for this planning
  // Guard-rail: ACU active but nobody carries the profile → the flag was probably lost in the
  // doctor sheet. Without it there is NO forced G2 and NO ACU day — exactly the "Dzierzek gets
  // G1s and her ACU disappeared" symptom — so surface it loudly instead of failing silently.
  if (acuOn && acuDocs.size === 0) {
    warnings.push(
      'Acupuncture activée mais aucun médecin du roster n\'a le profil « Acu lun. » : aucun ACU ne sera posé. ' +
        'Vérifie la fiche du médecin acupuncture (et la case « Jamais G1 » pour Dzierzek).',
    );
  }

  // Permanent rule "acupuncture doctor is always G2, never G1" is now enforced upstream by the garde
  // role balancer (via `forceG2` above), so no post-hoc swap is needed here.

  const grid: Record<DoctorId, Record<number, string>> = {};
  for (const doc of doctors) grid[doc] = {};

  // BASE presence: on the roster, not on congé, not on a part-time off day. Récup (comp-off) is
  // decided LATER — once U days are placed — because it depends on the real working count.
  const basePresent = (doc: DoctorId, day: number) =>
    PRESENT(avail(input, doc, day)) && !tpDays[doc].has(day);
  const isGarde = (doc: DoctorId, day: number) => gardeByDay[day]?.G1 === doc || gardeByDay[day]?.G2 === doc;
  // RS (repos de sécurité) is MANDATORY the day after a garde — it shows and counts even when it
  // lands on a part-timer's off day (only congé wins). It does NOT consume the part-timer's
  // worked-days quota: their normal TP pattern stays as computed, the RS is an extra displayed
  // day. (An hidden RS used to make the working count 8 instead of 9 → a CS slot vanished and a
  // doctor fell to HC.)
  const isRS = (doc: DoctorId, day: number) =>
    PRESENT(avail(input, doc, day)) && !isGarde(doc, day) &&
    ((gardeByDay[day - 1]?.G1 === doc || gardeByDay[day - 1]?.G2 === doc) ||
      // Le 1er : RS reporté de la garde tenue le dernier jour du mois précédent (garde du 1 bloquée).
      (day === 1 && carriedRS.has(doc)));

  // Pass 1 — fixed labels: absences, gardes, RS.
  for (const cd of days) {
    for (const doc of doctors) {
      const a = avail(input, doc, cd.day);
      if (a === 'conge') grid[doc][cd.day] = 'CA';
      // dispo / souhait_garde / no_garde → present, post assigned below.
      // Part-time off days (tpDays) are left BLANK on purpose — the grid must not reveal that a
      // doctor is part-time; their off days simply look like any normal day off.
    }
    const g = gardeByDay[cd.day] ?? {};
    if (g.G1) grid[g.G1][cd.day] = 'G1';
    if (g.G2) grid[g.G2][cd.day] = 'G2';
    for (const doc of doctors) if (isRS(doc, cd.day) && !grid[doc][cd.day]) grid[doc][cd.day] = 'RS';
  }

  // Univ (declared): a universitaire who posted their own constraint days gets U on EXACTLY those
  // days. If a declared day is also their garde: G1 → 'U+G1' (they're at the fac in the day, so
  // another doctor must hold the bloc 7h30-18h → a BM-BS post that day); G2 → 'U+G2' (evening garde
  // only, the day's G1 already covers the bloc, no replacement). Otherwise a plain 'U'.
  // (Placed BEFORE ACU and récup: the working count that gates those must know who is at the fac.)
  const bmbsDays = new Set<number>();
  // Jours où un universitaire déclaré est U+G2 : sa garde du soir tient, mais un remplaçant
  // de journée MM-MS doit être nommé (accord du 14/08 — symétrique du BM-BS pour U+G1).
  const uG2Days = new Set<number>();
  for (const doc of doctors) {
    if (univDays[doc].size === 0) continue;
    for (const day of univDays[doc]) {
      const cell = grid[doc][day];
      if (cell === 'G1') { grid[doc][day] = 'U+G1'; bmbsDays.add(day); }
      else if (cell === 'G2') { grid[doc][day] = 'U+G2'; uG2Days.add(day); }
      else if (basePresent(doc, day) && !cell) grid[doc][day] = 'U';
    }
  }

  // P acceptés (demandes validées par l'admin) : posés d'office, sans condition d'effectif, AVANT
  // la complétion Univ, l'ACU et la récup (la case remplie les écarte). De garde ce jour-là → G1
  // uniquement (le moteur des gardes l'impose) : 'P+G1' et un BM-BS couvre le bloc 7h30-18h.
  // Le RS du lendemain de garde prime sur le P (avertissement).
  for (const doc of doctors) {
    for (const day of [...pAccepted[doc]].sort((a, b) => a - b)) {
      const cell = grid[doc][day];
      if (cell === 'G1') { grid[doc][day] = 'P+G1'; bmbsDays.add(day); }
      else if (!cell && basePresent(doc, day)) grid[doc][day] = 'P';
      else if (cell === 'RS') warnings.push(`P accepté de ${doc} le ${day} non posé : repos de sécurité (garde la veille).`);
      else if (cell) warnings.push(`P accepté de ${doc} le ${day} non posé : case déjà occupée (${cell}).`);
    }
  }

  // "Travaillants" — the REAL daily headcount every staffing threshold uses (never the number of
  // doctors merely checked on the roster): on the roster, not on congé, not on a part-time off
  // day, and not at the university that day (U/U+G1/U+G2 — a universitaire may still hold an
  // evening garde but is absent from the day service). G1, G2, RS, ACU — and RÉCUP days — all
  // COUNT as working ("nous sommes 12 à travailler y compris les RS"); récup doctors are simply
  // not assignable to a post (the Pass-3 pool excludes them).
  // (Défini AVANT la Pass 2 : la complétion Univ cible les jours à fort effectif.)
  const U_CELLS = new Set(['U', 'U+G1', 'U+G2']);
  const compOff = new Set<string>(); // `${doctor}|${day}`
  // An RS cell counts as working even on a part-timer's off day (mandatory rest after a garde).
  const isWorking = (doc: DoctorId, day: number) =>
    (basePresent(doc, day) || grid[doc][day] === 'RS') && !U_CELLS.has(grid[doc][day] ?? '');
  const workingCount = (day: number) => doctors.filter((d) => isWorking(d, day)).length;

  // Pass 2 — University (U) : pour CHAQUE universitaire (jours déclarés ou non), compléter
  // automatiquement jusqu'au ratio du profil (spec §2 — les jours déclarés comptent dans le
  // total, l'algo complète le reste ; le bug « déclaré ⇒ plus d'auto-complétion » est corrigé).
  // Les jours ajoutés privilégient les jours à fort effectif (ceux qui partiraient en HC).
  // Skipped in July/August (academic break). Le déficit restant après cette passe peut encore
  // être comblé pendant la Pass 3 : les sièges HC d'un jour à surplus deviennent des jours U
  // (accord du 12/08) — l'avertissement « complétion partielle » n'est donc émis qu'à la fin.
  const isAcademicBreak = input.month === 7 || input.month === 8;
  const uTarget: Record<DoctorId, number> = {};
  const uCount: Record<DoctorId, number> = {};
  if (!isAcademicBreak) {
    for (const doc of doctors) {
      const prof = input.profiles?.[doc];
      if (!prof?.universitaire) continue;
      const ratio = Math.max(0, Math.min(100, prof.universityRatio ?? 50));
      const declaredPlaced = days.filter(
        (cd) => !cd.isWeekend && !cd.isHoliday && U_CELLS.has(grid[doc][cd.day] ?? ''),
      ).length;
      const candidates = days
        .filter((cd) => !cd.isWeekend && !cd.isHoliday && basePresent(doc, cd.day) && !grid[doc][cd.day])
        .map((cd) => cd.day);
      const kTotal = Math.round((ratio / 100) * (candidates.length + declaredPlaced));
      const kAuto = Math.max(0, kTotal - declaredPlaced);
      const chosen = pickUnivDays(candidates, kAuto, workingCount);
      for (const day of chosen) grid[doc][day] = 'U';
      uTarget[doc] = kTotal;
      uCount[doc] = declaredPlaced + chosen.length;
    }
  }

  // Acupuncture (Mondays + Wednesdays), only when ≥ 10 doctors work that day (below that, every
  // hand is needed for the mandatory posts). If on the G2 garde that day → 'ACU+G2' (ACU in the
  // day, garde from 18h). Wednesday exception: garde Tuesday (→ Wednesday RS) moves ACU to Thursday.
  const acuG2Days = new Set<number>();
  const placeAcu = (doc: DoctorId, day: number) => {
    const canAcu = grid[doc][day] === 'G2' || (basePresent(doc, day) && !grid[doc][day]);
    if (!canAcu) return;
    // ≥ 10: the 9-post core (G1, G2, 2 RS, 2 blocs, S, CS1, CS2) needs 9 bodies — the ACU is a
    // 10th. At 9 working an ACU would starve a core post (the self-check used to flag it).
    if (workingCount(day) < 10) {
      warnings.push(`ACU non posé le ${day} : moins de 10 médecins travaillants (le cœur de 9 postes passe d'abord).`);
      return;
    }
    if (grid[doc][day] === 'G2') { grid[doc][day] = 'ACU+G2'; acuG2Days.add(day); }
    else grid[doc][day] = 'ACU';
  };
  if (acuOn) {
    for (const cd of days) {
      if (cd.weekday === 0) {
        for (const doc of acuLundi) placeAcu(doc, cd.day); // Monday
      } else if (cd.weekday === 2) {
        for (const doc of acuMercredi) {
          if (isGarde(doc, cd.day - 1)) {
            // Tuesday garde → Wednesday RS → move ACU to Thursday.
            const thu = days.find((x) => x.day === cd.day + 1 && x.weekday === 3);
            if (thu) placeAcu(doc, thu.day);
          } else {
            placeAcu(doc, cd.day); // Wednesday
          }
        }
      }
    }
  }

  // Récup (comp-off) — échelle des travaillants du lundi (récup et RS comptent dedans) :
  //   ≥ 13 → le G1 du samedi a son lundi off ; ≥ 14 → le G2 du samedi aussi.
  // Based on WORKING doctors, never roster size. The acupuncture doctor is never compensated
  // (keeps her Monday ACU).
  for (const cd of days) {
    if (cd.weekday !== 5) continue; // Saturday
    const g = gardeByDay[cd.day];
    if (!g) continue;
    const md = days.find((x) => x.day === cd.day + 2);
    if (!md || md.weekday !== 0 || md.isHoliday) continue;
    const working = workingCount(md.day);
    const granted: (DoctorId | undefined)[] = [];
    if (working >= 13) granted.push(g.G1);
    if (working >= 14) granted.push(g.G2);
    for (const doc of granted) {
      if (!doc) continue;
      if (acuOn && acuDocs.has(doc)) continue;
      if (!basePresent(doc, md.day) || grid[doc][md.day]) continue; // congé/TP, or RS/U/ACU already there
      compOff.add(`${doc}|${md.day}`);
    }
  }

  // Pass 3 — day posts (weekdays only). MANDATORY core per the staffing table, then extras
  // following the working-count ladder, strictly limited to the spare capacity beyond the core:
  //   Core (priority order): [BM-BS if a U+G1 that day], BM, then Ped on Mon/Wed/Thu/Fri (the Ped
  //   IS one of the day's 2-3 "bloc" bodies, it replaces the 2nd BM — exactly one Ped those days,
  //   none on Tuesday) or a 2nd BM, then S, then the CS slots (2 at ≥ 9 working, 1 at 8).
  //   Extras ladder: 3rd BM (≥ 10) · CD (≥ 11, douleur-weighted) · P (≥ 12, présence-flagged
  //   doctors only) · MM/MS (≥ 12 AND the acupuncture doctor on garde; MS when her garde follows
  //   a daytime ACU). Whoever is left → HC (the admin adjusts manually beyond 14).
  //   CS1/CS2 get a DEDICATED equity engine (see the CS block below): combined per-doctor count
  //   prorated on presence days, hard cap 6 CS/doctor/month, per-doctor CS1/CS2 alternation, no
  //   CS two calendar days in a row, day-after-RS preferred on exact equity ties.
  const postCount: Record<DoctorId, Record<string, number>> = {};
  const totalPosts: Record<DoctorId, number> = {};
  for (const doc of doctors) { postCount[doc] = {}; totalPosts[doc] = 0; }
  // Les P acceptés comptent dans la charge (équité des autres postes).
  for (const doc of doctors) {
    for (const day of pAccepted[doc]) {
      if (grid[doc][day] === 'P' || grid[doc][day] === 'P+G1') {
        postCount[doc]['P'] = (postCount[doc]['P'] ?? 0) + 1;
        totalPosts[doc] += 1;
      }
    }
  }
  const csWeek = new Map<number, { CS1: number; CS2: number }>();
  const csMonth = { CS1: 0, CS2: 0 };
  // Deterministic rotation for tie-breaks: the alphabetical order shifted by the day number, so
  // early-sorted names no longer systematically win every tie.
  const alphaIdx = new Map([...doctors].sort((a, b) => a.localeCompare(b)).map((d, i) => [d, i]));

  // CS equity state. The old scheme balanced CS1 and CS2 as two independent posts, so a doctor
  // could end up "balanced" at 4 CS1 + 4 CS2 = 8 while a colleague (often taken by gardes/RS/U
  // when CS was handed out) sat at 2. The combined counter + presence prorata fixes that.
  const MAX_CS_PER_MONTH = 6;
  const csTotal: Record<DoctorId, number> = {};
  const cs1Cnt: Record<DoctorId, number> = {};
  const cs2Cnt: Record<DoctorId, number> = {};
  const lastCsDay: Record<DoctorId, number> = {};
  const presWeekdays: Record<DoctorId, number> = {};
  // HC equity state (spec §3) : compteur mensuel proraté sur les jours de présence + anti-série.
  const hcCnt: Record<DoctorId, number> = {};
  const lastHcDay: Record<DoctorId, number> = {};
  for (const doc of doctors) {
    csTotal[doc] = 0; cs1Cnt[doc] = 0; cs2Cnt[doc] = 0; lastCsDay[doc] = -9;
    hcCnt[doc] = 0; lastHcDay[doc] = -9;
    presWeekdays[doc] = days.filter(
      (cd) => !cd.isWeekend && !cd.isHoliday && isWorking(doc, cd.day) && !compOff.has(`${doc}|${cd.day}`),
    ).length;
  }

  for (const cd of days) {
    // Weekend / holiday: only gardes + RS exist. Everyone else present is off (blank).
    if (cd.isWeekend || cd.isHoliday) continue;

    const working = workingCount(cd.day);
    // Assignable pool: working, no cell yet, and not on récup (récup counts in `working` but
    // stays blank — the doctor is resting).
    let pool = doctors.filter(
      (doc) => isWorking(doc, cd.day) && !grid[doc][cd.day] && !compOff.has(`${doc}|${cd.day}`),
    );

    const assign = (doc: DoctorId, post: string) => {
      grid[doc][cd.day] = post;
      postCount[doc][post] = (postCount[doc][post] ?? 0) + 1;
      totalPosts[doc] += 1;
      pool = pool.filter((d) => d !== doc);
    };
    // Fairness pick: fewest of THIS post, then lightest total Pass-3 load (so specialty doctors
    // don't also top the generic posts), then day-rotated deterministic order.
    const rot = (doc: DoctorId) => ((alphaIdx.get(doc) ?? 0) + cd.day) % doctors.length;
    const leastFor = (post: string, candidates?: DoctorId[]): DoctorId | undefined => {
      const cands = [...(candidates ?? pool)];
      // Anti-répétition (spec §3.3) en FILTRE : celui qui tenait ce poste la veille est écarté
      // tant qu'une alternative existe (repli sinon) — le simple départage laissait passer les
      // séries quand son compteur restait strictement le plus bas deux jours de suite.
      const fresh = cands.filter((d) => grid[d][cd.day - 1] !== post);
      return (fresh.length ? fresh : cands).sort((a, b) => {
        const ca = postCount[a][post] ?? 0, cb = postCount[b][post] ?? 0;
        if (ca !== cb) return ca - cb;
        if (totalPosts[a] !== totalPosts[b]) return totalPosts[a] - totalPosts[b];
        return rot(a) - rot(b);
      })[0];
    };

    // How many CS slots today (2 at ≥ 9 working, 1 at 8), and which label lags for the
    // single-slot case (weekly balance first, monthly tie-break).
    const weekId = cd.day - cd.weekday; // day-number of that week's Monday (unique per week)
    const wk = csWeek.get(weekId) ?? { CS1: 0, CS2: 0 };
    csWeek.set(weekId, wk);
    const lag: 'CS1' | 'CS2' =
      wk.CS1 !== wk.CS2 ? (wk.CS1 < wk.CS2 ? 'CS1' : 'CS2') : csMonth.CS1 <= csMonth.CS2 ? 'CS1' : 'CS2';
    const csSlots = working >= 9 ? 2 : 1;
    // Core in two waves around the CS engine: S first (it carries the « Pas de S » eligibility
    // constraint), then CS picked from a still-wide pool (so its equity/cap logic has real
    // choice — filling CS last used to leave it the 2 leftover doctors, with zero freedom),
    // then the fully-generic blocs (BM / Ped) last.
    const g = gardeByDay[cd.day] ?? {};
    const acuOnGarde = [g.G1, g.G2].some((d) => d && acuDocs.has(d));

    // --- Poste IRM : un porteur chaque mardi SAUF le dernier mardi du mois. Réservé aux profils
    // « IRM », en rotation équitable. Ne remplace jamais un congé / RS / absence (seuls le pool et
    // le G1 du jour sont candidats) ; si personne n'est disponible, le poste reste non pourvu
    // avec un avertissement. Compatible garde côté G1 UNIQUEMENT (correction du 23/10 : jamais
    // IRM+G2) : le porteur devient IRM+G1 et un remplaçant de journée BM-BS couvre le bloc
    // 7h30-18h. L'IRM est attribué AVANT le P : le mardi, son porteur sort du pool, les deux
    // postes tombant alors sur deux médecins distincts.
    let irmOnG1 = false;
    if (irmDays.has(cd.day)) {
      const poolCands = pool.filter((d) => irmDocs.has(d));
      const gardeCands = [g.G1].filter(
        (d): d is DoctorId => !!d && irmDocs.has(d) && grid[d][cd.day] === 'G1',
      );
      const pick = [...poolCands, ...gardeCands].sort((a, b) => {
        const ca = postCount[a]['IRM'] ?? 0, cb = postCount[b]['IRM'] ?? 0;
        if (ca !== cb) return ca - cb;
        if (totalPosts[a] !== totalPosts[b]) return totalPosts[a] - totalPosts[b];
        return rot(a) - rot(b);
      })[0];
      if (pick !== undefined) {
        if (poolCands.includes(pick)) {
          assign(pick, 'IRM');
        } else {
          grid[pick][cd.day] = 'IRM+G1';
          postCount[pick]['IRM'] = (postCount[pick]['IRM'] ?? 0) + 1;
          totalPosts[pick] += 1;
          irmOnG1 = true;
        }
      } else if (irmDocs.size > 0) {
        warnings.push(`IRM non pourvu le ${cd.day} : aucun médecin habilité disponible (congé / RS / G2 ce jour-là / absence).`);
      }
    }

    // --- Poste P (accord du 14/08) : programmé PAR JOUR — mardi si ≥ 13 travaillants, jeudi
    // et vendredi si ≥ 11, jamais lundi ni mercredi. Réservé aux profils « P ». Compatible
    // avec une garde du soir : le porteur devient P+G1/P+G2 et un remplaçant de journée est
    // nommé dans le cœur (BM-BS pour couvrir le bloc du G1, MM-MS pour le G2).
    // P automatique : jamais un jour qui a déjà un P accepté, et jamais pour un médecin qui a au
    // moins un P accepté dans le mois (ses P viennent de ses demandes).
    const pDay =
      !pAcceptedDays.has(cd.day) &&
      ((cd.weekday === 1 && working >= 13) ||
        ((cd.weekday === 3 || cd.weekday === 4) && working >= 11));
    const autoP = (d: DoctorId) => presenceDocs.has(d) && pAccepted[d].size === 0;
    let pOnG1 = false;
    let pOnG2 = false;
    if (pDay) {
      const poolCands = pool.filter(autoP);
      const gardeCands = [g.G1, g.G2].filter(
        (d): d is DoctorId => !!d && autoP(d) && (grid[d][cd.day] === 'G1' || grid[d][cd.day] === 'G2'),
      );
      const pick = [...poolCands, ...gardeCands].sort((a, b) => {
        const ca = postCount[a]['P'] ?? 0, cb = postCount[b]['P'] ?? 0;
        if (ca !== cb) return ca - cb;
        if (totalPosts[a] !== totalPosts[b]) return totalPosts[a] - totalPosts[b];
        return rot(a) - rot(b);
      })[0];
      if (pick !== undefined) {
        if (poolCands.includes(pick)) {
          assign(pick, 'P');
        } else {
          const role = grid[pick][cd.day]; // 'G1' | 'G2'
          grid[pick][cd.day] = role === 'G1' ? 'P+G1' : 'P+G2';
          postCount[pick]['P'] = (postCount[pick]['P'] ?? 0) + 1;
          totalPosts[pick] += 1;
          if (role === 'G1') pOnG1 = true;
          else pOnG2 = true;
        }
      }
    }

    const coreFirst: string[] = [];
    // Remplacements de journée (accord du 14/08) : quand le G1 est absent du service en journée
    // (U+G1, P+G1) → BM-BS couvre le bloc 7h30-18h ; quand le G2 du soir est indisponible en
    // journée (U+G2, acu de garde, P+G2) → MM-MS.
    if (bmbsDays.has(cd.day) || pOnG1 || irmOnG1) coreFirst.push('BM-BS');
    if (uG2Days.has(cd.day) || acuOnGarde || pOnG2) coreFirst.push('MM-MS');
    coreFirst.push('S');
    // Ped IS one of the day's blocs on Mon/Wed/Thu/Fri: it replaces the 2nd BM (exactly one Ped
    // those days, none on Tuesday). The ≥10 extra below still adds a plain BM.
    const coreRest: string[] = ['BM', PED_DAYS.has(cd.weekday) ? 'Ped' : 'BM'];

    // --- Spec §3 : on choisit d'abord QUI part en HC, ensuite on distribue les postes ---
    // (l'ancien « HC = le reste » concentrait les HC sur les mêmes personnes plusieurs jours
    // d'affilée). Sélection par équité : plus faible compteur HC proraté sur la présence,
    // jamais deux jours de suite si évitable, profils « Jamais HC » exclus, et les candidats
    // uniques d'un poste réservé qui va tourner (CD, P) sont protégés.
    const cdSorted = pool
      .filter((doc) => douleurPoids[doc] >= 1)
      .sort((a, b) => {
        const ra = (postCount[a]['CD'] ?? 0) / douleurPoids[a];
        const rb = (postCount[b]['CD'] ?? 0) / douleurPoids[b];
        return ra !== rb ? ra - rb : rot(a) - rot(b);
      });
    const extrasPlanned = (() => {
      let b = pool.length - coreFirst.length - coreRest.length - csSlots;
      let n = 0;
      if (b > 0 && working >= 10) { n++; b--; } // 3e BM
      if (b > 0 && working >= 11 && cdSorted.length) { n++; b--; } // CD
      return n;
    })();
    let hcToday = Math.max(0, pool.length - (coreFirst.length + coreRest.length + csSlots + extrasPlanned));
    if (hcToday > 0) {
      const protectedDocs = new Set<DoctorId>();
      if (working >= 11 && cdSorted.length) protectedDocs.add(cdSorted[0]); // le CD du jour
      const hcSort = (arr: DoctorId[]) => [...arr].sort((a, b) => {
        const ra = hcCnt[a] / Math.max(presWeekdays[a], 1);
        const rb = hcCnt[b] / Math.max(presWeekdays[b], 1);
        if (ra !== rb) return ra - rb; // équité prorata d'abord
        const sa = lastHcDay[a] === cd.day - 1 ? 1 : 0;
        const sb = lastHcDay[b] === cd.day - 1 ? 1 : 0;
        if (sa !== sb) return sa - sb; // puis anti-série
        if (totalPosts[a] !== totalPosts[b]) return totalPosts[b] - totalPosts[a]; // le plus chargé souffle
        return rot(a) - rot(b);
      });
      const takeHc = (doc: DoctorId) => {
        assign(doc, 'HC');
        hcCnt[doc] += 1;
        lastHcDay[doc] = cd.day;
        hcToday -= 1;
      };
      // Universitaire sous son ratio présent un jour à surplus : son siège HC devient un jour
      // U (accord du 12/08 — le ratio prime sur la régularité). Le déficit le plus grand passe
      // en premier ; les candidats protégés (seul CD/P possible) restent sur leur poste.
      const univNeedy = pool
        .filter((d) => (uTarget[d] ?? 0) > (uCount[d] ?? 0) && !protectedDocs.has(d))
        .sort((a, b) => (uTarget[b] - uCount[b]) - (uTarget[a] - uCount[a]) || rot(a) - rot(b));
      for (const doc of univNeedy.slice(0, hcToday)) {
        grid[doc][cd.day] = 'U';
        uCount[doc] += 1;
        pool = pool.filter((d) => d !== doc);
        hcToday -= 1;
      }
      // L'anti-série est un FILTRE (pas un simple départage) : on ne repêche un médecin déjà
      // en HC la veille que si les candidats « frais » ne suffisent pas à remplir la journée.
      const eligible = pool.filter((d) => !noHC.has(d) && !protectedDocs.has(d));
      for (const doc of hcSort(eligible.filter((d) => lastHcDay[d] !== cd.day - 1)).slice(0, hcToday)) takeHc(doc);
      for (const doc of hcSort(eligible.filter((d) => lastHcDay[d] === cd.day - 1)).slice(0, hcToday)) takeHc(doc);
      // Dernier recours : tous les restants sont « Jamais HC »/protégés — avertir, ne pas planter.
      for (const doc of hcSort(pool.filter((d) => !protectedDocs.has(d))).slice(0, hcToday)) {
        warnings.push(`HC attribué à ${doc} le ${cd.day} malgré « Jamais HC » (aucun autre médecin disponible).`);
        takeHc(doc);
      }
    }

    // Extras ladder — only with spare capacity beyond the core AND the CS slots.
    let budget = pool.length - coreFirst.length - coreRest.length - csSlots;
    if (budget > 0 && working >= 10) {
      const doc = leastFor('BM'); // 3e bloc quand ≥ 10 travaillants
      if (doc) { assign(doc, 'BM'); budget -= 1; }
    }
    if (budget > 0 && working >= 11) {
      // Consultation douleur (CD) — RESERVED to doctors with a douleur profile (douleurPoids ≥ 1).
      // Esbuy (poids 2) does ~2× the others: lowest CD-count PER unit of weight wins.
      const cdCandidates = pool.filter((doc) => douleurPoids[doc] >= 1);
      if (cdCandidates.length) {
        const doc = [...cdCandidates].sort((a, b) => {
          const ra = (postCount[a]['CD'] ?? 0) / douleurPoids[a];
          const rb = (postCount[b]['CD'] ?? 0) / douleurPoids[b];
          return ra !== rb ? ra - rb : rot(a) - rot(b);
        })[0];
        assign(doc, 'CD');
        budget -= 1;
      }
    }
    // (P et MM-MS ne sont plus des extras : le P est programmé par jour plus haut, et les
    // remplacements BM-BS / MM-MS font partie du cœur — accord du 14/08.)

    // Core wave 1 — [BM-BS], [MM-MS], S. "Pas de S": the S post never goes to a flagged doctor; if nobody
    // else remains, S stays uncovered with a warning (flagged doctors fall through to other posts).
    for (const post of coreFirst) {
      if (pool.length === 0) break;
      const doc = post === 'S' ? leastFor('S', pool.filter((d) => !noS.has(d))) : leastFor(post);
      if (!doc) {
        if (post === 'S') warnings.push(`S non couvert le ${cd.day} : tous les médecins restants ont « Pas de S ».`);
        continue;
      }
      assign(doc, post);
    }

    // CS fill — dedicated equity: pick doctors by combined CS count prorated on their presence
    // days (hard cap 6/month), never two calendar days in a row (unless nobody else can),
    // day-after-RS preferred on exact ties, neutral rotation last. Labels: the single-slot day
    // takes the week-lagging label; with two slots each doctor gets the label they personally
    // lag on (per-doctor CS1/CS2 alternation), conflicts resolved by the bigger gap.
    const csLabelPref = (d: DoctorId): 'CS1' | 'CS2' =>
      cs1Cnt[d] < cs2Cnt[d] ? 'CS1' : cs2Cnt[d] < cs1Cnt[d] ? 'CS2' : lag;
    const csPick = (wantLabel?: 'CS1' | 'CS2'): DoctorId | undefined => {
      const underCap = pool.filter((d) => csTotal[d] < MAX_CS_PER_MONTH);
      if (!underCap.length) {
        if (pool.length) warnings.push(`CS non couvert le ${cd.day} : tous les médecins disponibles ont déjà ${MAX_CS_PER_MONTH} CS ce mois-ci.`);
        return undefined;
      }
      const noStreak = underCap.filter((d) => lastCsDay[d] !== cd.day - 1);
      return [...(noStreak.length ? noStreak : underCap)].sort((a, b) => {
        const ra = csTotal[a] / Math.max(presWeekdays[a], 1);
        const rb = csTotal[b] / Math.max(presWeekdays[b], 1);
        if (ra !== rb) return ra - rb; // équité quantité/prorata d'abord
        const rsA = grid[a][cd.day - 1] === 'RS' ? 0 : 1; // puis lendemain de RS
        const rsB = grid[b][cd.day - 1] === 'RS' ? 0 : 1;
        if (rsA !== rsB) return rsA - rsB;
        if (wantLabel) {
          // 2nd slot: prefer a doctor whose own lagging label COMPLEMENTS the 1st pick's,
          // so both get the label they personally need (fewer alternation conflicts).
          const wa = csLabelPref(a) === wantLabel ? 0 : 1;
          const wb = csLabelPref(b) === wantLabel ? 0 : 1;
          if (wa !== wb) return wa - wb;
        }
        if (totalPosts[a] !== totalPosts[b]) return totalPosts[a] - totalPosts[b];
        return rot(a) - rot(b);
      })[0];
    };
    const picked: DoctorId[] = [];
    for (let s = 0; s < csSlots && pool.length; s++) {
      const want = picked.length === 1 ? (csLabelPref(picked[0]) === 'CS1' ? 'CS2' : 'CS1') : undefined;
      const doc = csPick(want);
      if (!doc) break;
      picked.push(doc);
      pool = pool.filter((d) => d !== doc); // reserved; labelled and written just below
    }
    const labels: ('CS1' | 'CS2')[] = [];
    if (picked.length === 1) labels.push(lag);
    else if (picked.length === 2) {
      const p0 = csLabelPref(picked[0]);
      const p1 = csLabelPref(picked[1]);
      if (p0 !== p1) labels.push(p0, p1);
      else {
        const gap = (d: DoctorId) => Math.abs(cs1Cnt[d] - cs2Cnt[d]);
        const other: 'CS1' | 'CS2' = p0 === 'CS1' ? 'CS2' : 'CS1';
        if (gap(picked[0]) >= gap(picked[1])) labels.push(p0, other);
        else labels.push(other, p0);
      }
    }
    picked.forEach((doc, i) => {
      const label = labels[i];
      grid[doc][cd.day] = label;
      postCount[doc][label] = (postCount[doc][label] ?? 0) + 1;
      totalPosts[doc] += 1;
      csTotal[doc] += 1;
      (label === 'CS1' ? cs1Cnt : cs2Cnt)[doc] += 1;
      lastCsDay[doc] = cd.day;
      wk[label] += 1;
      csMonth[label] += 1;
    });

    // Core wave 2 — the generic blocs (BM / Ped), then leftover → HC.
    for (const post of coreRest) {
      if (pool.length === 0) break;
      const doc = leastFor(post);
      if (doc) assign(doc, post);
    }

    // Réparation anti-répétition (spec §3.3) : les derniers postes du jour se choisissent dans
    // un pool résiduel de 1-2 médecins — quand la répétition y était inévitable, on ÉCHANGE le
    // poste avec un autre porteur de poste générique du jour qui, lui, ne répéterait pas.
    const SWAPPABLE = new Set(['BM', 'Ped', 'S', 'HC']);
    for (const doc of doctors) {
      const post = grid[doc][cd.day] ?? '';
      if (!['BM', 'Ped', 'S'].includes(post) || grid[doc][cd.day - 1] !== post) continue;
      for (const other of doctors) {
        if (other === doc) continue;
        const op = grid[other][cd.day] ?? '';
        if (!SWAPPABLE.has(op) || op === post) continue;
        if (grid[other][cd.day - 1] === post) continue; // il répéterait ce poste à son tour
        if (grid[doc][cd.day - 1] === op) continue; // doc répéterait l'autre poste
        if (post === 'S' && noS.has(other)) continue;
        if (op === 'S' && noS.has(doc)) continue;
        if (op === 'HC' && noHC.has(doc)) continue;
        grid[doc][cd.day] = op;
        grid[other][cd.day] = post;
        postCount[doc][post] = (postCount[doc][post] ?? 1) - 1;
        postCount[doc][op] = (postCount[doc][op] ?? 0) + 1;
        postCount[other][op] = (postCount[other][op] ?? 1) - 1;
        postCount[other][post] = (postCount[other][post] ?? 0) + 1;
        if (op === 'HC') {
          hcCnt[doc] += 1;
          lastHcDay[doc] = cd.day;
          hcCnt[other] -= 1; // son HC du jour est annulé (lastHcDay reste prudent)
        }
        break;
      }
    }

    // Filet de sécurité : en régime normal le pool est vide ici (les HC ont été choisis en
    // tête de journée) — un reliquat signale un extra non pourvu, il part en HC compté.
    const hcCount = pool.length;
    for (const doc of [...pool]) {
      assign(doc, 'HC');
      hcCnt[doc] += 1;
      lastHcDay[doc] = cd.day;
    }

    // Self-check: verify the day's MINIMUM posts against its working count and warn about any
    // gap — a counting bug must show up in the amber banner, never as a silently wrong grid.
    if (working >= 8) {
      const nOf = (post: string) => doctors.filter((d) => grid[d][cd.day] === post).length;
      const missing: string[] = [];
      if (nOf('S') < 1) missing.push('S');
      const cs1 = nOf('CS1'), cs2 = nOf('CS2');
      if (working >= 9) {
        if (cs1 < 1) missing.push('CS1');
        if (cs2 < 1) missing.push('CS2');
      } else if (cs1 + cs2 < 1) missing.push('CS');
      const ped = nOf('Ped');
      if (PED_DAYS.has(cd.weekday) && ped < 1) missing.push('Ped');
      if (!PED_DAYS.has(cd.weekday) && ped > 0) missing.push('Ped un mardi (interdit)');
      if (nOf('BM') + ped < 2) missing.push('2 blocs (BM/Ped)');
      if (missing.length) {
        warnings.push(`Contrôle du ${cd.day} : poste(s) manquant(s) — ${missing.join(', ')} (${working} travaillants comptés).`);
      }
      if (hcCount > 0 && working <= 10) {
        warnings.push(`Contrôle du ${cd.day} : ${hcCount} HC alors que seulement ${working} travaillants — surplus inattendu (1er du mois sans RS ?).`);
      }
    }
  }

  // Complétion Univ : bilan APRÈS la Pass 3 — les conversions HC→U ont pu combler le déficit
  // laissé par le placement classique ; on n'avertit que sur le manque réellement restant.
  for (const doc of Object.keys(uTarget)) {
    if ((uCount[doc] ?? 0) < uTarget[doc]) {
      warnings.push(
        `Complétion Univ partielle pour ${doc} : ${uCount[doc]} jours U posés sur un objectif ` +
          `de ${uTarget[doc]} (effectif insuffisant certains jours).`,
      );
    }
  }

  return { status: 'feasible', days, grid, gardeEquity: gardes.equity, warnings };
}
