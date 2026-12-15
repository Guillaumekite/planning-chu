import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getSession } from '@/lib/auth';
import { getAvailability, setCell } from '@/lib/availability';
import { queryOne } from '@/db/client';
import { getRoster, isOnRoster } from '@/lib/doctors';

export const runtime = 'nodejs';

export async function GET(req: Request) {
  const s = await getSession();
  if (!s) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const url = new URL(req.url);
  const year = Number(url.searchParams.get('year'));
  const month = Number(url.searchParams.get('month'));
  if (!Number.isInteger(year) || !Number.isInteger(month)) return NextResponse.json({ error: 'Paramètres invalides' }, { status: 400 });
  // Seuls les médecins cochés « Ce mois » pour ce mois (roster admin) sont renvoyés — filtrage
  // en SQL, les données des décochés ne quittent pas la base. Un médecin coché voit les autres
  // cochés en lecture seule ; un médecin NON coché ne reçoit rien (onRoster: false → message).
  const doctorIds = await getRoster(year, month);
  if (s.role !== 'admin' && (s.doctorId == null || !doctorIds.includes(s.doctorId))) {
    return NextResponse.json({
      onRoster: false, doctorIds: [],
      availability: {}, congeStatus: {}, congeNote: {}, univ: {}, tpWork: {}, presence: {}, presenceNote: {},
    });
  }
  return NextResponse.json({ onRoster: true, doctorIds, ...(await getAvailability(year, month, undefined, { rosterOnly: true })) });
}

const PutBody = z.object({
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
  day: z.number().int().min(1).max(31),
  state: z.enum(['dispo', 'souhait_garde', 'no_garde', 'conge']),
  univ: z.boolean().optional(),
  tpWork: z.boolean().optional(),
  presence: z.boolean().optional(), // demande de présence (P) — profils « P » seulement
  doctorId: z.number().int().optional(),
});

export async function PUT(req: Request) {
  const s = await getSession();
  if (!s) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const parsed = PutBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Requête invalide' }, { status: 400 });

  // A doctor can only edit their own days; an admin must say which doctor.
  const doctorId = s.role === 'admin' ? parsed.data.doctorId : s.doctorId ?? undefined;
  if (doctorId == null) return NextResponse.json({ error: 'Médecin non identifié' }, { status: 400 });
  // Un médecin non inscrit au planning du mois ne peut pas y saisir de disponibilités.
  if (s.role !== 'admin' && !(await isOnRoster(parsed.data.year, parsed.data.month, doctorId))) {
    return NextResponse.json({ error: "Tu n'es pas inscrit au planning de ce mois. Contacte l'administrateur." }, { status: 403 });
  }

  // Le pinceau P n'existe que pour les médecins au profil « P » : un médecin sans ce profil ne
  // peut pas poser de demande (l'admin, lui, peut en poser pour n'importe qui).
  let presence = parsed.data.presence ?? false;
  if (presence && s.role !== 'admin') {
    const doc = await queryOne<{ presence: boolean }>(`SELECT presence FROM doctors WHERE id = $1`, [doctorId]);
    presence = !!doc?.presence;
  }
  await setCell(doctorId, parsed.data.year, parsed.data.month, parsed.data.day, parsed.data.state, parsed.data.univ ?? false, parsed.data.tpWork ?? false, presence);
  return NextResponse.json({ ok: true });
}
