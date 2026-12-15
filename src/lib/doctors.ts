// Data access for doctors, their login accounts, and the per-month roster.
import bcrypt from 'bcryptjs';
import { randomInt } from 'crypto';
import { query, queryOne } from '@/db/client';
import { ensureSchema } from '@/db/schema';

/** Readable temporary password (no ambiguous characters like O/0, l/1). */
export function generatePassword(length = 8): string {
  const chars = 'abcdefghijkmnpqrstuvwxyz23456789';
  let p = '';
  for (let i = 0; i < length; i++) p += chars[randomInt(chars.length)];
  return p;
}

export type DoctorRow = {
  id: number;
  name: string;
  universitaire: boolean;
  university_ratio: number;
  part_time: boolean;
  part_time_ratio: number;
  acupuncture: boolean;
  acu_lundi: boolean;
  acu_mercredi: boolean;
  douleur_poids: number;
  force_g2: boolean;
  no_s: boolean;
  no_hc: boolean;
  presence: boolean;
  irm: boolean;
  pediatre: boolean;
  has_account: boolean;
};

const DOCTOR_COLS =
  'universitaire, university_ratio, part_time, part_time_ratio, acupuncture, acu_lundi, acu_mercredi, douleur_poids, force_g2, no_s, no_hc, presence, irm, pediatre';

export async function listDoctors(): Promise<DoctorRow[]> {
  await ensureSchema();
  return query<DoctorRow>(
    `SELECT d.id, d.name, ${DOCTOR_COLS.split(', ').map((c) => `d.${c}`).join(', ')},
            (u.id IS NOT NULL) AS has_account
     FROM doctors d
     LEFT JOIN users u ON u.doctor_id = d.id
     ORDER BY d.name`,
  );
}

export async function createDoctor(name: string): Promise<DoctorRow> {
  await ensureSchema();
  const row = await queryOne<DoctorRow>(
    `INSERT INTO doctors (name) VALUES ($1)
     RETURNING id, name, ${DOCTOR_COLS}, false AS has_account`,
    [name],
  );
  return row!;
}

const EDITABLE = [
  'name', 'universitaire', 'university_ratio', 'part_time', 'part_time_ratio',
  'acupuncture', 'acu_lundi', 'acu_mercredi', 'douleur_poids', 'force_g2', 'no_s', 'no_hc', 'presence', 'irm', 'pediatre',
] as const;

export async function updateDoctor(id: number, patch: Record<string, unknown>): Promise<void> {
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const key of EDITABLE) {
    if (key in patch) {
      sets.push(`${key} = $${sets.length + 1}`);
      vals.push(patch[key]);
    }
  }
  if (!sets.length) return;
  vals.push(id);
  await query(`UPDATE doctors SET ${sets.join(', ')} WHERE id = $${vals.length}`, vals);
}

export async function deleteDoctor(id: number): Promise<void> {
  // Delete the login account too: the FK only sets doctor_id to NULL, and the orphaned
  // row would keep the username taken forever (blocking account creation if a doctor
  // with the same name is ever re-created).
  await query(`DELETE FROM users WHERE doctor_id = $1 AND role = 'medecin'`, [id]);
  await query(`DELETE FROM doctors WHERE id = $1`, [id]);
}

/** Create (or reset) a login account for a doctor: username = doctor name, given password. */
export async function setAccount(doctorId: number, username: string, password: string): Promise<void> {
  await ensureSchema();
  const hash = bcrypt.hashSync(password, 10);
  // A doctor has exactly ONE login account, keyed by doctor_id (NOT by username).
  // Keying on username breaks when a doctor is renamed after the account exists: the
  // reset then inserts a second row instead of updating, and login (case-insensitive)
  // returns the stale row. Delete any existing rows for this doctor — including any
  // duplicates left by earlier renames — and recreate a single fresh one.
  await query(`DELETE FROM users WHERE doctor_id = $1 AND role = 'medecin'`, [doctorId]);
  // Also reclaim the username from ORPHANED rows only (doctor deleted long ago, the FK
  // left doctor_id NULL) — otherwise the INSERT crashes on unique(username). Login is
  // case-insensitive, so match case-insensitively too.
  await query(
    `DELETE FROM users WHERE lower(username) = lower($1) AND role = 'medecin' AND doctor_id IS NULL`,
    [username],
  );
  // If the username is still taken it belongs to a LIVE account (another doctor with a
  // case-variant name, or an admin). Never delete it silently — fail loudly instead.
  // (unique(username) is case-sensitive, so it would NOT catch case-variant clashes.)
  const clash = await queryOne(`SELECT 1 FROM users WHERE lower(username) = lower($1)`, [username]);
  if (clash) throw new Error(`Le nom d'utilisateur « ${username} » est déjà pris par un autre compte.`);
  await query(
    `INSERT INTO users (username, password_hash, role, doctor_id, must_change_password)
     VALUES ($1, $2, 'medecin', $3, true)`,
    [username, hash, doctorId],
  );
}

export async function getRoster(year: number, month: number): Promise<number[]> {
  await ensureSchema();
  const rows = await query<{ doctor_id: number }>(
    `SELECT doctor_id FROM rosters WHERE year = $1 AND month = $2`,
    [year, month],
  );
  return rows.map((r) => r.doctor_id);
}

export async function setRoster(year: number, month: number, doctorIds: number[]): Promise<void> {
  await ensureSchema();
  await query(`DELETE FROM rosters WHERE year = $1 AND month = $2`, [year, month]);
  for (const id of doctorIds) {
    await query(`INSERT INTO rosters (year, month, doctor_id) VALUES ($1, $2, $3)`, [year, month, id]);
  }
}

export async function isOnRoster(year: number, month: number, doctorId: number): Promise<boolean> {
  await ensureSchema();
  return !!(await queryOne(
    `SELECT 1 FROM rosters WHERE year = $1 AND month = $2 AND doctor_id = $3`,
    [year, month, doctorId],
  ));
}

/**
 * Décoche UN médecin pour un mois (même source de vérité que la case « Ce mois » de l'admin).
 * Suppression ciblée d'une seule ligne — pas de réécriture de toute la liste — et rien d'autre :
 * ses disponibilités (table `availability`) sont conservées et réapparaissent s'il est recoché.
 * Renvoie false s'il n'était pas coché.
 */
export async function removeFromRoster(year: number, month: number, doctorId: number): Promise<boolean> {
  await ensureSchema();
  const rows = await query(
    `DELETE FROM rosters WHERE year = $1 AND month = $2 AND doctor_id = $3 RETURNING doctor_id`,
    [year, month, doctorId],
  );
  return rows.length > 0;
}
