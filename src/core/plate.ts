// 384-well plate geometry. Wells are always ordered row by row:
// A1, A2, ... A24, B1, ... P24 (the order the instrument stores them in).

export const N_ROWS = 16;
export const N_COLS = 24;
export const N_WELLS = N_ROWS * N_COLS;
export const ROWS = "ABCDEFGHIJKLMNOP".split("");
export const WELLS: string[] = ROWS.flatMap((r) =>
  Array.from({ length: N_COLS }, (_, c) => `${r}${c + 1}`),
);

export function wellIndex(well: string): number {
  return WELLS.indexOf(well);
}

export function rowCol(well: string): [number, number] {
  return [ROWS.indexOf(well[0]), Number(well.slice(1)) - 1];
}
