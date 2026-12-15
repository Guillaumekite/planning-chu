// Ce qu'un médecin occupe dans une grille de planning (brouillon ou publié) — sert à signaler,
// quand l'admin le retire du roster d'un mois, qu'un planning déjà publié le contient encore.
// Pur : ne lit que la grille. Rien n'est jamais modifié automatiquement.

/** Cases qui ne représentent pas du travail (vide, congé, absence). */
const NOT_ASSIGNED = new Set(['', 'CA', 'ABS']);

export type GridLoad = { gardes: number; jours: number; gardeDays: number[] };

/**
 * Charge d'un médecin dans une grille : `gardes` = nombre de G1/G2 (pures ou cumulées en
 * « poste+G1 »), `jours` = jours avec une affectation (hors vide/CA/ABS). null si le médecin
 * n'apparaît pas dans la grille ou n'y a aucune affectation.
 */
export function gridLoad(grid: Record<string, Record<number, string>>, name: string): GridLoad | null {
  const row = grid[name];
  if (!row) return null;
  let jours = 0;
  const gardeDays: number[] = [];
  for (const [d, raw] of Object.entries(row)) {
    const [main = '', evening] = (raw ?? '').split('+');
    if (NOT_ASSIGNED.has(main) && !evening) continue;
    jours += 1;
    if (main === 'G1' || main === 'G2' || evening === 'G1' || evening === 'G2') gardeDays.push(Number(d));
  }
  if (jours === 0) return null;
  gardeDays.sort((a, b) => a - b);
  return { gardes: gardeDays.length, jours, gardeDays };
}
