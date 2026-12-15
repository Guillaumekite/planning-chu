'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import AdminNav from '@/components/AdminNav';
import { MONTHS_FR, WEEKDAYS_FR, AVAIL_STATES, AVAIL_INFO, type Availability } from '@/lib/store';
import { buildMonth } from '@/engine/calendar';
import { DEFAULT_WEIGHTS } from '@/engine/types';

type Doc = { id: number; name: string; universitaire: boolean; partTime: boolean; presence: boolean };
type Avail = Record<string, Record<number, Availability>>;
type Conge = Record<string, Record<number, string>>;
type CongeNote = Record<string, Record<number, string>>;
type UnivMap = Record<string, Record<number, boolean>>;
type TpMap = Record<string, Record<number, boolean>>;
/** Demandes de P : nom → (jour → statut pending | approved | refused). */
type PresenceMap = Record<string, Record<number, string>>;
/** The garde-preference palette states plus the orthogonal "univ" / "tp" / "presence" brushes. */
type Brush = Availability | 'univ' | 'tp' | 'presence';

export default function DispoClient({ isAdmin, doctorId }: { isAdmin: boolean; doctorId: number | null }) {
  const [doctors, setDoctors] = useState<Doc[]>([]);
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [saved, setSaved] = useState<Avail>({});
  const [pending, setPending] = useState<Avail>({});
  const [conge, setConge] = useState<Conge>({});
  const [congeNote, setCongeNote] = useState<CongeNote>({});
  const [savedUniv, setSavedUniv] = useState<UnivMap>({});
  const [pendingUniv, setPendingUniv] = useState<UnivMap>({});
  const [savedTp, setSavedTp] = useState<TpMap>({});
  const [pendingTp, setPendingTp] = useState<TpMap>({});
  const [savedP, setSavedP] = useState<PresenceMap>({});
  const [pendingP, setPendingP] = useState<PresenceMap>({});
  const [presenceNote, setPresenceNote] = useState<CongeNote>({});
  const [brush, setBrush] = useState<Brush>('souhait_garde');
  const [savedMsg, setSavedMsg] = useState('');
  // Roster du mois (cases « Ce mois » de l'admin) — renvoyé par /api/availability, qui ne
  // renvoie QUE les données des médecins cochés. null = pas encore chargé.
  const [rosterIds, setRosterIds] = useState<number[] | null>(null);
  const [onRoster, setOnRoster] = useState(true);
  // Signalement après un retrait : le planning publié du mois contient encore le médecin.
  const [removalNotice, setRemovalNotice] = useState<{ name: string; month: string; gardes: number; jours: number; gardeDays: number[] } | null>(null);

  useEffect(() => {
    fetch('/api/doctors').then((r) => (r.ok ? r.json() : { doctors: [] })).then((d) => {
      const all: Doc[] = (d.doctors ?? []).map((x: { id: number; name: string; universitaire?: boolean; part_time?: boolean; presence?: boolean }) =>
        ({ id: x.id, name: x.name, universitaire: !!x.universitaire, partTime: !!x.part_time, presence: !!x.presence }));
      // Un médecin voit tout le monde (lecture seule) avec sa propre ligne en premier.
      setDoctors(isAdmin ? all : [...all.filter((x) => x.id === doctorId), ...all.filter((x) => x.id !== doctorId)]);
    });
  }, [isAdmin, doctorId]);

  const loadAvail = useCallback(async () => {
    const r = await fetch(`/api/availability?year=${year}&month=${month}`);
    if (r.ok) {
      const d = await r.json();
      setSaved(d.availability ?? {}); setPending(d.availability ?? {}); setConge(d.congeStatus ?? {});
      setCongeNote(d.congeNote ?? {});
      setSavedUniv(d.univ ?? {}); setPendingUniv(d.univ ?? {});
      setSavedTp(d.tpWork ?? {}); setPendingTp(d.tpWork ?? {});
      setSavedP(d.presence ?? {}); setPendingP(d.presence ?? {}); setPresenceNote(d.presenceNote ?? {});
      setRosterIds(d.doctorIds ?? []); setOnRoster(d.onRoster !== false);
    }
  }, [year, month]);
  useEffect(() => { loadAvail(); }, [loadAvail]);

  const days = buildMonth(year, month, DEFAULT_WEIGHTS, []);
  // Lignes affichées : uniquement les médecins cochés pour ce mois (filtre déjà appliqué aux
  // données par le serveur ; ici on ne fait que choisir les lignes de la grille).
  const rosterSet = new Set(rosterIds ?? []);
  const visible = doctors.filter((d) => rosterSet.has(d.id));
  const monthLabel = `${MONTHS_FR[month - 1].toLowerCase()} ${year}`;
  const dirty = JSON.stringify(saved) !== JSON.stringify(pending)
    || JSON.stringify(savedUniv) !== JSON.stringify(pendingUniv)
    || JSON.stringify(savedTp) !== JSON.stringify(pendingTp)
    || JSON.stringify(savedP) !== JSON.stringify(pendingP);
  const stateOf = (name: string, day: number): Availability => pending[name]?.[day] ?? 'dispo';
  const univOf = (name: string, day: number): boolean => !!pendingUniv[name]?.[day];
  // Un médecin ne peut modifier que sa propre ligne ; les autres sont en lecture seule.
  const canEdit = (doc: Doc) => isAdmin || doc.id === doctorId;
  const self = doctors.find((d) => d.id === doctorId);
  // The Univ brush is ALWAYS offered to the admin (even before any doctor has the flag, so the
  // button is discoverable); for a doctor it appears only if their own row is universitaire —
  // the other rows are read-only, so the brush would be useless otherwise.
  const hasUniversitaire = isAdmin || !!self?.universitaire;
  const tpOf = (name: string, day: number): boolean => !!pendingTp[name]?.[day];
  // The TP brush is offered to the admin always (discoverable) and to a doctor only if their own
  // row is part-time — exactly like the Univ brush for universitaire doctors.
  const hasPartTime = isAdmin || !!self?.partTime;
  // Les légendes, elles, s'affichent dès qu'une ligne visible porte le marqueur.
  const showUnivLegend = hasUniversitaire || visible.some((d) => d.universitaire);
  const showTpLegend = hasPartTime || visible.some((d) => d.partTime);
  // Pinceau P : l'admin le voit toujours ; un médecin seulement si sa fiche a le profil « P ».
  const hasPresence = isAdmin || !!self?.presence;
  const showPresenceLegend = hasPresence || visible.some((d) => d.presence);
  const presenceOf = (name: string, day: number): string | undefined => pendingP[name]?.[day];

  function cellLook(name: string, day: number): { label: string; cls: string } {
    const st = stateOf(name, day);
    const u = univOf(name, day) && st !== 'conge'; // congé can't also be a fac day
    const tp = tpOf(name, day) && st !== 'conge'; // congé can't also be a requested working day
    let base: { label: string; cls: string };
    if (st === 'conge') {
      const status = conge[name]?.[day];
      if (status === 'approved') base = { label: 'Congé', cls: 'bg-green-300 text-green-900' };
      else if (status === 'refused') base = { label: 'Congé', cls: 'bg-red-300 text-red-900 line-through' };
      else base = { label: AVAIL_INFO[st].label, cls: AVAIL_INFO[st].cls };
    } else {
      base = { label: AVAIL_INFO[st].label, cls: AVAIL_INFO[st].cls };
    }
    // Orthogonal markers: keep the garde-preference background, add a ring. Label priority when a
    // cell has no garde label: garde > TP > U. TP = emerald ring; Univ = indigo ring.
    // P (demande de présence) : anneau rose en attente, vert accepté, rouge (barré) refusé —
    // prioritaire sur les autres anneaux ; le libellé ajoute « P » à la préférence de garde.
    const pSt = st !== 'conge' ? presenceOf(name, day) : undefined;
    if (pSt) {
      const ring = pSt === 'approved' ? ' ring-2 ring-inset ring-green-600 font-semibold'
        : pSt === 'refused' ? ' ring-2 ring-inset ring-red-600 line-through'
        : ' ring-2 ring-inset ring-pink-500';
      const bg = base.label ? base.cls : pSt === 'approved' ? 'bg-pink-100 text-pink-800' : 'bg-white text-pink-700';
      return { label: base.label ? `${base.label}·P` : 'P', cls: `${bg}${ring}` };
    }
    const rings = `${tp ? ' ring-2 ring-inset ring-emerald-500' : ''}${u ? ' ring-2 ring-inset ring-indigo-500' : ''}`;
    if (tp || u) {
      const fallback = tp ? 'TP' : 'U';
      return { label: base.label || fallback, cls: `${base.cls}${rings}` };
    }
    return base;
  }

  // Refused leave grouped into consecutive-day runs, with the admin's note, for the recap below the grid.
  function refusedRuns(name: string, statuses: Conge = conge, notes: CongeNote = congeNote): { start: number; end: number; note?: string }[] {
    const rdays = Object.keys(statuses[name] ?? {}).map(Number)
      .filter((d) => statuses[name]?.[d] === 'refused').sort((a, b) => a - b);
    const runs: { start: number; end: number; note?: string }[] = [];
    for (const d of rdays) {
      const last = runs[runs.length - 1];
      if (last && d === last.end + 1) last.end = d; else runs.push({ start: d, end: d });
    }
    for (const r of runs) {
      for (let d = r.start; d <= r.end; d++) { const n = notes[name]?.[d]; if (n) { r.note = n; break; } }
    }
    return runs;
  }
  const m = MONTHS_FR[month - 1].toLowerCase();
  const fmtRange = (r: { start: number; end: number }) =>
    r.start === r.end ? `le ${r.start} ${m}` : `du ${r.start} au ${r.end} ${m}`;
  // Le récap des refus reste personnel pour un médecin (le motif des autres n'y a pas sa place).
  const recapDoctors = isAdmin ? visible : visible.filter((d) => d.id === doctorId);
  const anyRefused = recapDoctors.some((d) => refusedRuns(d.name).length > 0);
  // P refusés : on ne garde que les demandes encore posées (statut enregistré = refused).
  const refusedP = (name: string) => refusedRuns(name, savedP, presenceNote);
  const anyRefusedP = recapDoctors.some((d) => refusedP(d.name).length > 0);

  function apply(name: string, day: number) {
    const doc = visible.find((d) => d.name === name);
    if (!doc || !canEdit(doc)) return;
    setSavedMsg('');
    if (brush === 'univ') {
      // Univ days are only meaningful for universitaire doctors — ignore clicks on other rows.
      if (!doctors.find((d) => d.name === name)?.universitaire) return;
      setPendingUniv((p) => {
        const row = { ...(p[name] ?? {}) };
        if (row[day]) delete row[day]; else row[day] = true;
        return { ...p, [name]: row };
      });
      return;
    }
    if (brush === 'presence') {
      // P : profils « P » seulement, lundi → vendredi, jamais sur un congé. Bascule on/off ;
      // réactiver un P déjà enregistré retrouve son statut (pas de nouvelle demande).
      if (!doc.presence) return;
      const cd = days.find((x) => x.day === day);
      if (!cd || cd.isWeekend || stateOf(name, day) === 'conge') return;
      if (pendingTp[name]?.[day]) {
        // P (présence) et TP (jour off souhaité) s'excluent : le P remplace le marqueur TP.
        setPendingTp((p) => { const row = { ...(p[name] ?? {}) }; delete row[day]; return { ...p, [name]: row }; });
      }
      setPendingP((p) => {
        const row = { ...(p[name] ?? {}) };
        if (row[day]) delete row[day]; else row[day] = savedP[name]?.[day] ?? 'pending';
        return { ...p, [name]: row };
      });
      return;
    }
    if (brush === 'tp') {
      // TP (jour off souhaité) days are only meaningful for part-time doctors — ignore other rows.
      if (!doctors.find((d) => d.name === name)?.partTime) return;
      // Incompatible with G+ : wishing a garde implies working that day, so no off marker on it.
      if (stateOf(name, day) === 'souhait_garde') return;
      // Incompatible avec une demande de P (présence = jour travaillé).
      if (presenceOf(name, day)) return;
      setPendingTp((p) => {
        const row = { ...(p[name] ?? {}) };
        if (row[day]) delete row[day]; else row[day] = true;
        return { ...p, [name]: row };
      });
      return;
    }
    // Painting G+ over a TP off-marker removes the marker (the two are mutually exclusive).
    if (brush === 'souhait_garde' && pendingTp[name]?.[day]) {
      setPendingTp((p) => {
        const row = { ...(p[name] ?? {}) };
        delete row[day];
        return { ...p, [name]: row };
      });
    }
    // Un congé efface la demande de P du même jour (absent ≠ présent).
    if (brush === 'conge' && pendingP[name]?.[day]) {
      setPendingP((p) => { const row = { ...(p[name] ?? {}) }; delete row[day]; return { ...p, [name]: row }; });
    }
    setPending((p) => {
      const row = { ...(p[name] ?? {}) };
      if (brush === 'dispo') delete row[day]; else row[day] = brush;
      return { ...p, [name]: row };
    });
  }

  function navigate(delta: number) {
    if (dirty && !confirm('Tu as des modifications non enregistrées. Continuer sans enregistrer ?')) return;
    let m = month + delta, y = year;
    if (m < 1) { m = 12; y -= 1; } else if (m > 12) { m = 1; y += 1; }
    setMonth(m); setYear(y); setRemovalNotice(null); setSavedMsg('');
  }

  async function save() {
    const names = new Set([
      ...Object.keys(saved), ...Object.keys(pending), ...Object.keys(savedUniv), ...Object.keys(pendingUniv),
      ...Object.keys(savedTp), ...Object.keys(pendingTp), ...Object.keys(savedP), ...Object.keys(pendingP),
    ]);
    const changes: { name: string; day: number; state: Availability; univ: boolean; tpWork: boolean; presence: boolean }[] = [];
    for (const name of names) {
      const a = saved[name] ?? {}; const b = pending[name] ?? {};
      const su = savedUniv[name] ?? {}; const pu = pendingUniv[name] ?? {};
      const st = savedTp[name] ?? {}; const pt = pendingTp[name] ?? {};
      const sp = savedP[name] ?? {}; const pp = pendingP[name] ?? {};
      const dayset = new Set([...Object.keys(a), ...Object.keys(b), ...Object.keys(su), ...Object.keys(pu), ...Object.keys(st), ...Object.keys(pt), ...Object.keys(sp), ...Object.keys(pp)].map(Number));
      for (const day of dayset) {
        const beforeState = a[day] ?? 'dispo'; const afterState = b[day] ?? 'dispo';
        const beforeUniv = !!su[day]; const afterUniv = !!pu[day];
        const beforeTp = !!st[day]; const afterTp = !!pt[day];
        const beforeP = !!sp[day]; const afterP = !!pp[day];
        if (beforeState !== afterState || beforeUniv !== afterUniv || beforeTp !== afterTp || beforeP !== afterP) {
          changes.push({ name, day, state: afterState, univ: afterUniv, tpWork: afterTp, presence: afterP });
        }
      }
    }
    for (const c of changes) {
      const id = doctors.find((d) => d.name === c.name)?.id;
      await fetch('/api/availability', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ year, month, day: c.day, state: c.state, univ: c.univ, tpWork: c.tpWork, presence: c.presence, doctorId: isAdmin ? id : undefined }),
      });
    }
    await loadAvail();
    setSavedMsg(`✓ ${changes.length} modification(s) enregistrée(s).`);
  }

  /** Admin : retire le médecin du planning du mois (= décoche « Ce mois » côté admin). Ses
   * disponibilités sont conservées ; un planning publié qui le contient est signalé, pas modifié. */
  async function removeFromMonth(doc: Doc) {
    if (dirty) { alert('Enregistre d\'abord tes modifications en cours avant de retirer un médecin.'); return; }
    setSavedMsg(''); setRemovalNotice(null);
    const r = await fetch(`/api/roster?year=${year}&month=${month}&doctorId=${doc.id}`);
    const info = r.ok ? await r.json() : {};
    const pub = info.published as { gardes: number; jours: number; gardeDays: number[] } | null | undefined;
    const warn = pub
      ? `\n\n⚠ Le planning PUBLIÉ de ${monthLabel} contient ${doc.name} (${pub.gardes} garde(s), ${pub.jours} jour(s) affecté(s)). Il ne sera PAS modifié automatiquement.`
      : '';
    if (!confirm(`Retirer ${doc.name} du planning de ${monthLabel} ?\n\nSes disponibilités saisies sont conservées : le recocher dans « Planning des gardes » les fera réapparaître.${warn}`)) return;
    const res = await fetch('/api/roster', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ year, month, doctorId: doc.id }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { alert(data.error ?? 'Échec du retrait.'); return; }
    await loadAvail();
    setSavedMsg(`✓ ${doc.name} retiré(e) du planning de ${monthLabel}.`);
    if (data.published) setRemovalNotice({ name: doc.name, month: monthLabel, ...data.published });
  }

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    window.location.href = '/';
  }

  return (
    <main className="w-full p-6 font-sans text-gray-900 select-none">
      <div className="mb-1 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-bold">{isAdmin ? 'Disponibilités des médecins' : 'Mes disponibilités'}</h1>
          {isAdmin && <Link href="/planning" className="text-sm font-medium text-blue-600 hover:underline">← Planning commun</Link>}
        </div>
        {isAdmin ? (
          <AdminNav active="disponibilites" />
        ) : (
          <div className="flex items-center gap-4 text-sm">
            <Link href="/planning" className="font-medium text-blue-600 hover:underline">← Planning commun</Link>
            <button onClick={logout} className="text-gray-500 hover:text-red-600">Déconnexion</button>
          </div>
        )}
      </div>
      <p className="mb-4 text-sm text-gray-500">
        Choisis un état, applique-le sur les jours, puis clique <b>Enregistrer</b>.
        {!isAdmin && onRoster && <> Ta ligne est en haut ; celles des autres médecins sont affichées à titre indicatif (lecture seule).</>}
      </p>
      {!isAdmin && doctorId == null && (
        <p className="mb-4 rounded border border-amber-300 bg-amber-50 p-2 text-sm text-amber-800">
          Ton compte n&apos;est pas relié à une fiche médecin : tout est en lecture seule. Contacte l&apos;administrateur.
        </p>
      )}

      {(isAdmin || onRoster) && (
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className="text-sm text-gray-500">État :</span>
        {AVAIL_STATES.map((s) => (
          <button key={s} onClick={() => setBrush(s)}
            className={`rounded px-3 py-1.5 text-sm ${AVAIL_INFO[s].cls} ${brush === s ? 'ring-2 ring-blue-500' : 'ring-1 ring-gray-300'}`}>
            {AVAIL_INFO[s].label ? `${AVAIL_INFO[s].label} — ` : ''}{AVAIL_INFO[s].legend}
          </button>
        ))}
        {hasUniversitaire && (
          <button onClick={() => setBrush('univ')}
            className={`rounded px-3 py-1.5 text-sm text-indigo-700 ${brush === 'univ' ? 'bg-indigo-100 ring-2 ring-blue-500' : 'bg-white ring-2 ring-inset ring-indigo-400'}`}>
            U — Contrainte université (se combine avec G+/G−)
          </button>
        )}
        {hasPartTime && (
          <button onClick={() => setBrush('tp')}
            className={`rounded px-3 py-1.5 text-sm text-emerald-700 ${brush === 'tp' ? 'bg-emerald-100 ring-2 ring-blue-500' : 'bg-white ring-2 ring-inset ring-emerald-400'}`}>
            TP — Jour non travaillé souhaité (temps partiel)
          </button>
        )}
        {hasPresence && (
          <button onClick={() => setBrush('presence')}
            className={`rounded px-3 py-1.5 text-sm text-pink-700 ${brush === 'presence' ? 'bg-pink-100 ring-2 ring-blue-500' : 'bg-white ring-2 ring-inset ring-pink-400'}`}>
            P — Demande de présence (lun→ven, se combine avec G+/G−)
          </button>
        )}
      </div>
      )}

      {/* Tout est ancré à GAUCHE avec des largeurs fixes : rien ne se déplace selon la longueur
          du mois, et le bouton Enregistrer garde une position fixe (le message vient APRÈS). */}
      <div className="mb-4 flex items-center gap-2">
        <button onClick={() => navigate(-1)} className="w-10 rounded border border-gray-300 py-1.5 text-sm hover:bg-gray-50">‹</button>
        <span className="inline-block w-52 text-center text-lg font-semibold">{MONTHS_FR[month - 1]} {year}</span>
        <button onClick={() => navigate(1)} className="w-10 rounded border border-gray-300 py-1.5 text-sm hover:bg-gray-50">›</button>
        <button onClick={save} disabled={!dirty} className="ml-6 w-32 rounded bg-green-600 py-2 text-sm font-medium text-white hover:bg-green-700 disabled:opacity-40">Enregistrer</button>
        {dirty
          ? <span className="text-sm text-amber-600">● non enregistré</span>
          : savedMsg
            ? <span className="text-sm text-green-700">{savedMsg}</span>
            : null}
      </div>

      {removalNotice && (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">
            ⚠ Le planning publié de {removalNotice.month} contient encore {removalNotice.name} :
            {' '}{removalNotice.gardes} garde(s){removalNotice.gardeDays.length > 0 && <> (le{removalNotice.gardeDays.length > 1 ? 's' : ''} {removalNotice.gardeDays.join(', ')})</>},
            {` ${removalNotice.jours} jour(s) affecté(s). Rien n'a été modifié.`}
          </p>
          <p className="mt-1">Au choix, depuis « Planning des gardes » :</p>
          <ul className="ml-5 list-disc">
            <li><b>Le laisser tel quel</b> si le retrait ne concerne que les mois à venir ou une erreur de saisie ;</li>
            <li><b>Le corriger à la main</b> (« Modifier » le planning publié) pour réattribuer ses gardes et postes, puis republier ;</li>
            <li><b>Régénérer</b> le mois (sans lui) puis republier — attention, tout le mois est recalculé.</li>
          </ul>
        </div>
      )}

      {rosterIds === null ? (
        <p className="text-sm text-gray-400">Chargement…</p>
      ) : !isAdmin && !onRoster ? (
        <p className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          {`Tu n'es pas inscrit au planning de ${monthLabel}. Si c'est une erreur, contacte l'administrateur.`}
        </p>
      ) : visible.length === 0 ? (
        <p className="rounded border border-gray-200 bg-gray-50 p-3 text-sm text-gray-600">
          {`La liste des médecins de ${monthLabel} n'est pas encore établie par l'administrateur.`}
          {isAdmin && <> Coche-les (case « Ce mois ») dans <Link href="/admin" className="font-medium text-blue-600 hover:underline">Planning des gardes</Link>.</>}
        </p>
      ) : (
        // Calendrier en ligne : 1er → fin du mois sur une ligne par médecin.
        <div className="overflow-x-auto rounded-lg border border-gray-200">
          <table className="border-collapse text-center text-sm">
            <thead>
              <tr>
                <th className="sticky left-0 z-10 border-b border-r border-gray-200 bg-gray-50 px-2 py-1.5 text-left">Médecin</th>
                {days.map((d) => (
                  <th key={d.day} className={`w-9 min-w-9 border-b border-gray-200 px-0 py-1 ${d.isWeekend ? 'bg-amber-100' : 'bg-gray-50'}`}>
                    <div className="text-[10px] text-gray-500">{WEEKDAYS_FR[d.weekday]}</div>
                    <div className="text-sm font-semibold">{d.day}</div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map((doc) => {
                const editable = canEdit(doc);
                const mine = !isAdmin && doc.id === doctorId;
                return (
                  <tr key={doc.id}>
                    <td className={`sticky left-0 z-10 border-r border-gray-200 px-2 py-1.5 text-left whitespace-nowrap ${mine ? 'bg-blue-50 font-semibold text-blue-900' : 'bg-white font-medium'}`}>
                      <span className="flex items-center justify-between gap-2">
                        {doc.name}
                        {isAdmin && (
                          <button onClick={() => removeFromMonth(doc)} title={`Retirer ${doc.name} du planning de ${monthLabel}`}
                            aria-label={`Retirer ${doc.name} du planning de ${monthLabel}`}
                            className="rounded px-1 text-xs text-gray-400 hover:bg-red-50 hover:text-red-600">✕</button>
                        )}
                      </span>
                    </td>
                    {days.map((d) => {
                      const c = cellLook(doc.name, d.day);
                      const refused = conge[doc.name]?.[d.day] === 'refused';
                      const note = refused ? congeNote[doc.name]?.[d.day] : undefined;
                      const pSt = presenceOf(doc.name, d.day);
                      const pNote = presenceNote[doc.name]?.[d.day];
                      const title = refused ? (note ? `Congé refusé — motif : ${note}` : 'Congé refusé')
                        : pSt === 'refused' ? (pNote ? `P refusé — motif : ${pNote}` : 'P refusé')
                        : pSt === 'approved' ? 'P accepté' : pSt ? 'P en attente de validation' : undefined;
                      return <td key={d.day} title={title} onClick={editable ? () => apply(doc.name, d.day) : undefined} className={`h-9 w-9 min-w-9 border border-gray-100 p-0 text-xs ${editable ? 'cursor-pointer' : 'cursor-default'} ${d.isWeekend ? 'ring-1 ring-amber-100' : ''} ${c.cls}`}>{c.label || ' '}</td>;
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-4 text-sm text-gray-500">
        Congé : <span className="rounded bg-blue-200 px-1 text-blue-800">en attente</span> →
        <span className="ml-1 rounded bg-green-300 px-1 text-green-900">validé</span> ou
        <span className="ml-1 rounded bg-red-300 px-1 text-red-900">refusé</span> par l&apos;admin (après enregistrement).
      </p>

      {anyRefused && (
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3">
          <p className="mb-1 text-sm font-semibold text-red-800">Congés refusés — {MONTHS_FR[month - 1]} {year}</p>
          <ul className="space-y-1 text-sm text-red-700">
            {recapDoctors.flatMap((doc) => refusedRuns(doc.name).map((r, i) => (
              <li key={`${doc.id}-${i}`}>
                {isAdmin && <span className="font-medium">{doc.name} — </span>}
                <span>{fmtRange(r)}</span>
                {r.note ? <span> — <span className="font-medium">motif :</span> {r.note}</span> : <span className="text-red-500"> — sans motif</span>}
              </li>
            )))}
          </ul>
        </div>
      )}
      {anyRefusedP && (
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3">
          <p className="mb-1 text-sm font-semibold text-red-800">P refusés — {MONTHS_FR[month - 1]} {year}</p>
          <ul className="space-y-1 text-sm text-red-700">
            {recapDoctors.flatMap((doc) => refusedP(doc.name).map((r, i) => (
              <li key={`p-${doc.id}-${i}`}>
                {isAdmin && <span className="font-medium">{doc.name} — </span>}
                <span>{fmtRange(r)}</span>
                {r.note ? <span> — <span className="font-medium">motif :</span> {r.note}</span> : <span className="text-red-500"> — sans motif</span>}
              </li>
            )))}
          </ul>
        </div>
      )}
      {showPresenceLegend && (
        <p className="mt-1 text-sm text-gray-500">
          <span className="rounded px-1 text-pink-700 ring-2 ring-inset ring-pink-500">P</span> Demande de présence
          (profils « P », lundi → vendredi) : <span className="rounded px-1 ring-2 ring-inset ring-pink-500">en attente</span> →
          <span className="ml-1 rounded bg-pink-100 px-1 ring-2 ring-inset ring-green-600">acceptée</span> ou
          <span className="ml-1 rounded px-1 line-through ring-2 ring-inset ring-red-600">refusée</span> par l&apos;admin.
          Un P accepté est posé d&apos;office : il se cumule avec une G1 mais interdit la G2 ce jour-là.
        </p>
      )}
      {showUnivLegend && (
        <p className="mt-1 text-sm text-gray-500">
          <span className="rounded px-1 ring-2 ring-inset ring-indigo-500">U</span> Contrainte université : marqueur
          indépendant (anneau indigo) — se cumule avec une préférence de garde (G+/G−) sur le même jour.
        </p>
      )}
      {showTpLegend && (
        <p className="mt-1 text-sm text-gray-500">
          <span className="rounded px-1 ring-2 ring-inset ring-emerald-500">TP</span> Jour qu&apos;un
          médecin à temps partiel ne souhaite <b>pas</b> travailler : marqueur indépendant (anneau
          émeraude). Le moteur garantit ces jours off et complète les autres jours off selon le
          ratio ; s&apos;il y en a plus que le quota, seul le quota est honoré (avertissement à la
          génération). Incompatible avec G+ (souhaiter une garde implique de travailler ce jour).
        </p>
      )}
    </main>
  );
}
