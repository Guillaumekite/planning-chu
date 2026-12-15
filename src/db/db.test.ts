import { describe, it, expect, beforeAll, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { query, queryOne } from './client';
import { ensureSchema } from './schema';
import { setCell, setPresenceStatus, getAvailability } from '@/lib/availability';
import { setAccount, deleteDoctor, setRoster, getRoster } from '@/lib/doctors';
import { savePublished } from '@/lib/plannings';
import type { Session } from '@/lib/auth';

// Les routes API lisent la session via cookies() (contexte requête Next) : on la simule.
const session: { current: Session | null } = { current: null };
vi.mock('@/lib/auth', () => ({ getSession: async () => session.current }));

// Uses the embedded PGlite database (no external Postgres needed).
describe('database layer (PGlite)', () => {
  beforeAll(async () => {
    await ensureSchema();
  });

  it('creates the schema and round-trips a doctor + user', async () => {
    await query('DELETE FROM users');
    await query('DELETE FROM doctors');

    const doc = await queryOne<{ id: number; name: string }>(
      `INSERT INTO doctors (name, part_time, part_time_ratio) VALUES ($1, $2, $3) RETURNING id, name`,
      ['FABRE', true, 50],
    );
    expect(doc?.name).toBe('FABRE');

    await query(
      `INSERT INTO users (username, password_hash, role, doctor_id) VALUES ($1, $2, $3, $4)`,
      ['FABRE', 'hash', 'medecin', doc!.id],
    );
    const user = await queryOne<{ username: string; role: string }>(
      `SELECT username, role FROM users WHERE username = $1`,
      ['FABRE'],
    );
    expect(user).toEqual({ username: 'FABRE', role: 'medecin' });
  });

  it('stores config (e.g. the view passcode) and availability', async () => {
    await query(
      `INSERT INTO app_config (key, value) VALUES ('passcode', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      ['chuguyane'],
    );
    const cfg = await queryOne<{ value: string }>(`SELECT value FROM app_config WHERE key = 'passcode'`);
    expect(cfg?.value).toBe('chuguyane');

    const doc = await queryOne<{ id: number }>(`SELECT id FROM doctors WHERE name = 'FABRE'`);
    await query(
      `INSERT INTO availability (doctor_id, year, month, day, state, conge_status)
       VALUES ($1, 2026, 9, 10, 'conge', 'pending')
       ON CONFLICT (doctor_id, year, month, day) DO UPDATE SET state = EXCLUDED.state`,
      [doc!.id],
    );
    const av = await queryOne<{ state: string; conge_status: string }>(
      `SELECT state, conge_status FROM availability WHERE doctor_id = $1 AND year = 2026 AND month = 9 AND day = 10`,
      [doc!.id],
    );
    expect(av).toEqual({ state: 'conge', conge_status: 'pending' });
  });

  it('round-trips the tp_work marker on availability', async () => {
    const doc = await queryOne<{ id: number }>(`SELECT id FROM doctors WHERE name = 'FABRE'`);
    await query(
      `INSERT INTO availability (doctor_id, year, month, day, state, tp_work)
       VALUES ($1, 2026, 9, 12, 'dispo', true)
       ON CONFLICT (doctor_id, year, month, day)
       DO UPDATE SET state = EXCLUDED.state, tp_work = EXCLUDED.tp_work`,
      [doc!.id],
    );
    const av = await queryOne<{ state: string; tp_work: boolean }>(
      `SELECT state, tp_work FROM availability WHERE doctor_id = $1 AND year = 2026 AND month = 9 AND day = 12`,
      [doc!.id],
    );
    expect(av).toEqual({ state: 'dispo', tp_work: true });
  });

  it('setCell : G+ (souhait_garde) est exclusif du marqueur TP off — tp_work forcé à false', async () => {
    const doc = await queryOne<{ id: number }>(`SELECT id FROM doctors WHERE name = 'FABRE'`);
    await setCell(doc!.id, 2026, 9, 14, 'souhait_garde', false, true); // tpWork demandé mais G+ → refusé
    const av = await queryOne<{ state: string; tp_work: boolean }>(
      `SELECT state, tp_work FROM availability WHERE doctor_id = $1 AND year = 2026 AND month = 9 AND day = 14`,
      [doc!.id],
    );
    expect(av).toEqual({ state: 'souhait_garde', tp_work: false });
  });

  it('setCell P : demande en attente, statut conservé quand on change G+/G−, effacé quand on retire le P', async () => {
    const doc = await queryOne<{ id: number }>(`SELECT id FROM doctors WHERE name = 'FABRE'`);
    const id = doc!.id;
    // jeudi 15 octobre 2026
    await setCell(id, 2026, 10, 15, 'dispo', false, false, true);
    let row = await queryOne<{ presence_req: boolean; presence_status: string | null }>(
      `SELECT presence_req, presence_status FROM availability WHERE doctor_id = $1 AND year = 2026 AND month = 10 AND day = 15`, [id]);
    expect(row).toEqual({ presence_req: true, presence_status: 'pending' });

    await setPresenceStatus(id, [{ year: 2026, month: 10, day: 15 }], 'approved');
    await setCell(id, 2026, 10, 15, 'souhait_garde', false, false, true); // P + G+ : statut gardé
    row = await queryOne(`SELECT presence_req, presence_status FROM availability WHERE doctor_id = $1 AND year = 2026 AND month = 10 AND day = 15`, [id]);
    expect(row).toEqual({ presence_req: true, presence_status: 'approved' });
    const av = await getAvailability(2026, 10);
    expect(av.presence.FABRE?.[15]).toBe('approved');

    await setCell(id, 2026, 10, 15, 'souhait_garde', false, false, false); // P retiré
    row = await queryOne(`SELECT presence_req, presence_status FROM availability WHERE doctor_id = $1 AND year = 2026 AND month = 10 AND day = 15`, [id]);
    expect(row).toEqual({ presence_req: false, presence_status: null });
  });

  it('setCell P : refusé un week-end ou un jour de congé, et exclusif du marqueur TP off', async () => {
    const doc = await queryOne<{ id: number }>(`SELECT id FROM doctors WHERE name = 'FABRE'`);
    const id = doc!.id;
    await setCell(id, 2026, 10, 17, 'dispo', false, false, true); // samedi 17 → rien à stocker
    expect(await queryOne(`SELECT 1 FROM availability WHERE doctor_id = $1 AND year = 2026 AND month = 10 AND day = 17`, [id])).toBeNull();
    await setCell(id, 2026, 10, 16, 'conge', false, false, true); // congé : pas de P
    let row = await queryOne(`SELECT presence_req FROM availability WHERE doctor_id = $1 AND year = 2026 AND month = 10 AND day = 16`, [id]);
    expect(row).toEqual({ presence_req: false });
    await setCell(id, 2026, 10, 14, 'dispo', false, true, true); // P + TP off → le P gagne
    row = await queryOne(`SELECT presence_req, tp_work FROM availability WHERE doctor_id = $1 AND year = 2026 AND month = 10 AND day = 14`, [id]);
    expect(row).toEqual({ presence_req: true, tp_work: false });
  });

  // Regression: resetting a password after a case-only rename must NOT create a
  // duplicate account. The account is keyed by doctor_id, not username — otherwise
  // the INSERT ON CONFLICT (username) inserted a second row and login (which matches
  // lower(username)) returned the stale row, rejecting the new password.
  it('reset after a case-only rename keeps one account and the new password works', async () => {
    await query('DELETE FROM users');
    await query('DELETE FROM doctors');

    const doc = await queryOne<{ id: number }>(
      `INSERT INTO doctors (name) VALUES ($1) RETURNING id`,
      ['Nguyen'],
    );
    await setAccount(doc!.id, 'Nguyen', 'oldpass'); // original account
    await setAccount(doc!.id, 'NGUYEN', 'newpass'); // renamed doctor -> reset

    const count = await queryOne<{ n: number }>(
      `SELECT count(*)::int AS n FROM users WHERE doctor_id = $1`,
      [doc!.id],
    );
    expect(count?.n).toBe(1);

    // Login exactly as /api/auth/login does it (case-insensitive lookup).
    const user = await queryOne<{ password_hash: string }>(
      `SELECT * FROM users WHERE lower(username) = lower($1)`,
      ['NGUYEN'],
    );
    expect(user && bcrypt.compareSync('newpass', user.password_hash)).toBe(true);
  });

  // Regression: deleting a doctor left the users row behind (doctor_id set to NULL by
  // the FK). Re-creating a doctor with the same name then made "créer le compte" fail
  // silently: the INSERT hit the unique(username) constraint against the orphaned row.
  it('supprimer un médecin supprime aussi son compte ; recréer le même nom permet de créer le compte', async () => {
    await query('DELETE FROM users');
    await query('DELETE FROM doctors');

    const doc1 = await queryOne<{ id: number }>(
      `INSERT INTO doctors (name) VALUES ($1) RETURNING id`,
      ['Martin'],
    );
    await setAccount(doc1!.id, 'Martin', 'pass1');
    await deleteDoctor(doc1!.id);

    const orphans = await queryOne<{ n: number }>(
      `SELECT count(*)::int AS n FROM users WHERE lower(username) = 'martin'`,
    );
    expect(orphans?.n).toBe(0); // no orphaned account left behind

    // Re-create a doctor with the same name and create their account (the admin button).
    const doc2 = await queryOne<{ id: number }>(
      `INSERT INTO doctors (name) VALUES ($1) RETURNING id`,
      ['Martin'],
    );
    await setAccount(doc2!.id, 'Martin', 'pass2'); // must not throw on unique(username)

    const user = await queryOne<{ doctor_id: number; password_hash: string }>(
      `SELECT * FROM users WHERE lower(username) = 'martin'`,
    );
    expect(user?.doctor_id).toBe(doc2!.id);
    expect(user && bcrypt.compareSync('pass2', user.password_hash)).toBe(true);
  });

  // Even if an orphaned row already exists in a deployed DB (deleted doctor from before
  // the fix), setAccount must reclaim the username instead of crashing on unique(username).
  it('setAccount récupère un username orphelin (ligne users sans doctor)', async () => {
    await query('DELETE FROM users');
    await query('DELETE FROM doctors');

    // Orphaned account: doctor deleted long ago, FK left doctor_id NULL.
    await query(
      `INSERT INTO users (username, password_hash, role, doctor_id) VALUES ('Durand', 'oldhash', 'medecin', NULL)`,
    );

    const doc = await queryOne<{ id: number }>(
      `INSERT INTO doctors (name) VALUES ($1) RETURNING id`,
      ['Durand'],
    );
    await setAccount(doc!.id, 'Durand', 'newpass'); // must not throw

    const rows = await query<{ doctor_id: number | null; password_hash: string }>(
      `SELECT doctor_id, password_hash FROM users WHERE lower(username) = 'durand'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].doctor_id).toBe(doc!.id);
    expect(bcrypt.compareSync('newpass', rows[0].password_hash)).toBe(true);
  });

  // doctors.name UNIQUE is case-SENSITIVE, so 'Dupont' and 'DUPONT' can coexist as two
  // living doctors. Reclaiming the username must NOT silently delete the other doctor's
  // account — it must fail loudly so the admin sees the conflict.
  it("setAccount refuse d'écraser le compte d'un autre médecin homonyme (casse différente)", async () => {
    await query('DELETE FROM users');
    await query('DELETE FROM doctors');

    const d1 = await queryOne<{ id: number }>(`INSERT INTO doctors (name) VALUES ('Dupont') RETURNING id`);
    await setAccount(d1!.id, 'Dupont', 'pass1');
    const d2 = await queryOne<{ id: number }>(`INSERT INTO doctors (name) VALUES ('DUPONT') RETURNING id`);

    await expect(setAccount(d2!.id, 'DUPONT', 'pass2')).rejects.toThrow();

    // d1's account is untouched and still works.
    const rows = await query<{ doctor_id: number | null; password_hash: string }>(
      `SELECT doctor_id, password_hash FROM users WHERE lower(username) = 'dupont'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].doctor_id).toBe(d1!.id);
    expect(bcrypt.compareSync('pass1', rows[0].password_hash)).toBe(true);
  });
});

describe('équité V2 — accès données (PGlite)', () => {
  beforeAll(async () => {
    await ensureSchema();
  });

  it('listPublishedBetween : bornes ancrage ≤ m < cible, mois postérieurs exclus', async () => {
    const { savePublished, listPublishedBetween } = await import('@/lib/plannings');
    await query(`DELETE FROM plannings`);
    for (const m of [8, 9, 10, 11]) {
      await savePublished(2026, m, { A: { 1: 'G1' } }, [{ day: 1, weekday: 0, isWeekend: false, isHoliday: false }], {});
    }
    const rows = await listPublishedBetween({ year: 2026, month: 9 }, { year: 2026, month: 11 });
    expect(rows.map((r) => r.month)).toEqual([9, 10]);
    // Cible ≤ ancrage → vide (régénération d'un mois d'avant l'ancrage).
    const none = await listPublishedBetween({ year: 2026, month: 9 }, { year: 2026, month: 9 });
    expect(none).toEqual([]);
  });

  it('getEquityV2 : true par défaut, bascule via setEquityV2', async () => {
    const { getEquityV2, setEquityV2 } = await import('@/lib/config');
    await query(`DELETE FROM app_config WHERE key = 'equity_v2'`);
    expect(await getEquityV2()).toBe(true); // clé absente = on
    await setEquityV2(false);
    expect(await getEquityV2()).toBe(false);
    await setEquityV2(true);
    expect(await getEquityV2()).toBe(true);
  });
});

// Roster du mois = source de vérité de « travaille ce mois-là » : filtre la page Disponibilités,
// le retrait admin décoche, le recochage rend les dispos, un non-admin est bloqué.
describe('roster du mois × page Disponibilités', () => {
  const Y = 2027, M = 3;
  let a: number, b: number;
  const admin: Session = { userId: 1, username: 'admin', role: 'admin', doctorId: null, mustChangePassword: false };
  const medecin = (doctorId: number): Session => ({ userId: 2, username: 'x', role: 'medecin', doctorId, mustChangePassword: false });
  const get = async (mod: { GET: (r: Request) => Promise<Response> }, qs: string) => mod.GET(new Request(`http://t/api?${qs}`));
  const send = async (fn: (r: Request) => Promise<Response>, body: unknown) =>
    fn(new Request('http://t/api', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));

  beforeAll(async () => {
    await query('DELETE FROM users');
    await query('DELETE FROM doctors');
    await query(`DELETE FROM plannings WHERE year = $1 AND month = $2`, [Y, M]);
    a = (await queryOne<{ id: number }>(`INSERT INTO doctors (name) VALUES ('ALPHA') RETURNING id`))!.id;
    b = (await queryOne<{ id: number }>(`INSERT INTO doctors (name) VALUES ('BRAVO') RETURNING id`))!.id;
    await setCell(a, Y, M, 4, 'souhait_garde');
    await setCell(b, Y, M, 5, 'conge');
    await setCell(b, Y, M, 9, 'no_garde', true);
    await setRoster(Y, M, [a, b]);
  });

  it('getAvailability rosterOnly : un médecin décoché est exclu en SQL', async () => {
    await setRoster(Y, M, [a]);
    const av = await getAvailability(Y, M, undefined, { rosterOnly: true });
    expect(Object.keys(av.availability)).toEqual(['ALPHA']);
    expect(av.univ.BRAVO).toBeUndefined();
    // Sans filtre (solde, etc.) rien ne change.
    expect((await getAvailability(Y, M)).availability.BRAVO).toEqual({ 5: 'conge', 9: 'no_garde' });
    await setRoster(Y, M, [a, b]);
  });

  it('GET /api/availability : admin et médecin coché ne reçoivent que les cochés', async () => {
    const route = await import('@/app/api/availability/route');
    await setRoster(Y, M, [a]);
    session.current = admin;
    let d = await (await get(route, `year=${Y}&month=${M}`)).json();
    expect(d.doctorIds).toEqual([a]);
    expect(Object.keys(d.availability)).toEqual(['ALPHA']);
    session.current = medecin(a);
    d = await (await get(route, `year=${Y}&month=${M}`)).json();
    expect(d.onRoster).toBe(true);
    expect(Object.keys(d.availability)).toEqual(['ALPHA']);
    await setRoster(Y, M, [a, b]);
  });

  it('médecin NON coché : ne reçoit rien et ne peut pas écrire (403)', async () => {
    const route = await import('@/app/api/availability/route');
    await setRoster(Y, M, [a]);
    session.current = medecin(b);
    const d = await (await get(route, `year=${Y}&month=${M}`)).json();
    expect(d).toMatchObject({ onRoster: false, doctorIds: [], availability: {} });
    const res = await send(route.PUT, { year: Y, month: M, day: 10, state: 'souhait_garde' });
    expect(res.status).toBe(403);
    expect(await queryOne(`SELECT 1 FROM availability WHERE doctor_id = $1 AND year = $2 AND month = $3 AND day = 10`, [b, Y, M])).toBeNull();
    // Coché, il peut écrire.
    session.current = medecin(a);
    expect((await send(route.PUT, { year: Y, month: M, day: 10, state: 'souhait_garde' })).status).toBe(200);
    await setCell(a, Y, M, 10, 'dispo');
    await setRoster(Y, M, [a, b]);
  });

  it('DELETE /api/roster : refusé à un non-admin (401), rien ne bouge', async () => {
    const route = await import('@/app/api/roster/route');
    session.current = medecin(a);
    const del = (body: unknown) => route.DELETE(new Request('http://t/api/roster', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }));
    expect((await del({ year: Y, month: M, doctorId: b })).status).toBe(401);
    session.current = null;
    expect((await del({ year: Y, month: M, doctorId: b })).status).toBe(401);
    expect((await getRoster(Y, M)).sort()).toEqual([a, b].sort());
  });

  it('DELETE /api/roster (admin) = décochage ; dispos conservées ; recochage = données retrouvées', async () => {
    const route = await import('@/app/api/roster/route');
    const avRoute = await import('@/app/api/availability/route');
    session.current = admin;
    const res = await route.DELETE(new Request('http://t/api/roster', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ year: Y, month: M, doctorId: b }) }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, removed: true, published: null });
    // Même source de vérité que la case « Ce mois » de l'admin (GET /api/roster).
    expect((await (await get(route, `year=${Y}&month=${M}`)).json()).doctorIds).toEqual([a]);
    // Invisible sur la page Disponibilités…
    expect(Object.keys((await (await get(avRoute, `year=${Y}&month=${M}`)).json()).availability)).toEqual(['ALPHA']);
    // … mais ses dispos sont toujours en base.
    const n = await queryOne<{ n: number }>(`SELECT count(*)::int AS n FROM availability WHERE doctor_id = $1 AND year = $2 AND month = $3`, [b, Y, M]);
    expect(n?.n).toBe(2);
    // Recoché par l'admin (PUT /api/roster, comme la case « Ce mois ») → tout réapparaît.
    expect((await send(route.PUT, { year: Y, month: M, doctorIds: [a, b] })).status).toBe(200);
    const d = await (await get(avRoute, `year=${Y}&month=${M}`)).json();
    expect(d.availability.BRAVO).toEqual({ 5: 'conge', 9: 'no_garde' });
    expect(d.univ.BRAVO).toEqual({ 9: true });
    expect(d.congeStatus.BRAVO).toEqual({ 5: 'pending' });
  });

  it('planning publié contenant le médecin : signalé (avant et après), jamais modifié', async () => {
    const route = await import('@/app/api/roster/route');
    session.current = admin;
    const grid = { ALPHA: { 1: 'G1', 2: 'RS' }, BRAVO: { 1: 'G2', 2: 'RS', 3: 'BM', 4: 'IRM+G1' } };
    await savePublished(Y, M, grid, [], null);
    const pre = await (await get(route, `year=${Y}&month=${M}&doctorId=${b}`)).json();
    expect(pre.published).toEqual({ gardes: 2, jours: 4, gardeDays: [1, 4] });
    const res = await route.DELETE(new Request('http://t/api/roster', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ year: Y, month: M, doctorId: b }) }));
    expect((await res.json()).published).toEqual({ gardes: 2, jours: 4, gardeDays: [1, 4] });
    const row = await queryOne<{ grid: unknown }>(`SELECT grid FROM plannings WHERE year = $1 AND month = $2`, [Y, M]);
    const stored = typeof row!.grid === 'string' ? JSON.parse(row!.grid) : row!.grid;
    expect(stored).toEqual(grid);
    await query(`DELETE FROM plannings WHERE year = $1 AND month = $2`, [Y, M]);
    session.current = null;
  });
});
