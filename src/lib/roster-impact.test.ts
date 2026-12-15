import { describe, it, expect } from 'vitest';
import { gridLoad } from './roster-impact';

describe('gridLoad', () => {
  const grid = {
    A: { 1: 'G1', 2: 'RS', 3: 'BM', 4: 'U+G2', 5: 'CA', 6: '', 7: 'IRM+G1' },
    B: { 1: 'CA', 2: 'ABS', 3: '' },
  };
  it('compte gardes (pures et cumulées) et jours affectés', () => {
    expect(gridLoad(grid, 'A')).toEqual({ gardes: 3, jours: 5, gardeDays: [1, 4, 7] });
  });
  it('null si absent de la grille ou sans aucune affectation', () => {
    expect(gridLoad(grid, 'Z')).toBeNull();
    expect(gridLoad(grid, 'B')).toBeNull();
  });
});
