import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getSession } from '@/lib/auth';
import { getRoster, setRoster, removeFromRoster } from '@/lib/doctors';
import { publishedLoad } from '@/lib/plannings';
import { queryOne } from '@/db/client';

export const runtime = 'nodejs';

async function requireAdmin() {
  const s = await getSession();
  return s && s.role === 'admin' ? s : null;
}

export async function GET(req: Request) {
  if (!(await requireAdmin())) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const url = new URL(req.url);
  const year = Number(url.searchParams.get('year'));
  const month = Number(url.searchParams.get('month'));
  if (!Number.isInteger(year) || !Number.isInteger(month)) return NextResponse.json({ error: 'Paramètres invalides' }, { status: 400 });
  // ?doctorId=… : en plus, ce que le planning PUBLIÉ du mois contient pour ce médecin (affiché
  // dans la confirmation de retrait, AVANT de retirer — lecture seule).
  const doctorParam = url.searchParams.get('doctorId');
  if (doctorParam != null) {
    const doc = await doctorById(Number(doctorParam));
    if (!doc) return NextResponse.json({ error: 'Médecin introuvable' }, { status: 404 });
    return NextResponse.json({ doctorIds: await getRoster(year, month), published: await publishedLoad(year, month, doc.name) });
  }
  return NextResponse.json({ doctorIds: await getRoster(year, month) });
}

async function doctorById(id: number) {
  if (!Number.isInteger(id)) return null;
  return queryOne<{ id: number; name: string }>(`SELECT id, name FROM doctors WHERE id = $1`, [id]);
}

const DeleteBody = z.object({
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
  doctorId: z.number().int(),
});

/**
 * Retire UN médecin du roster d'un mois (= décoche sa case « Ce mois » côté admin). Admin
 * seulement. Ses disponibilités ne sont pas touchées. Renvoie aussi ce que le planning publié
 * du mois contient encore pour lui — signalé, jamais modifié automatiquement.
 */
export async function DELETE(req: Request) {
  if (!(await requireAdmin())) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const parsed = DeleteBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Requête invalide' }, { status: 400 });
  const { year, month, doctorId } = parsed.data;
  const doc = await doctorById(doctorId);
  if (!doc) return NextResponse.json({ error: 'Médecin introuvable' }, { status: 404 });
  const removed = await removeFromRoster(year, month, doctorId);
  return NextResponse.json({ ok: true, removed, published: await publishedLoad(year, month, doc.name) });
}

const PutBody = z.object({
  year: z.number().int(),
  month: z.number().int().min(1).max(12),
  doctorIds: z.array(z.number().int()),
});

export async function PUT(req: Request) {
  if (!(await requireAdmin())) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const parsed = PutBody.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Requête invalide' }, { status: 400 });
  await setRoster(parsed.data.year, parsed.data.month, parsed.data.doctorIds);
  return NextResponse.json({ ok: true });
}
