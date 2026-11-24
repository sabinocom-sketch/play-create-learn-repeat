export type ProtectedDocument = {
  skuCode: "SUDOKU-200" | "MUSIC-L01-PT" | "MUSIC-L02-PT";
  slug: string;
  title: string;
  shortTitle: string;
  description: string;
  locale: "pt-PT";
  priceMinor: number;
  sourceFile: string;
  downloadName: string;
};

export const protectedDocuments: readonly ProtectedDocument[] = [
  {
    skuCode: "SUDOKU-200",
    slug: "sudoku-200-desafios",
    title: "Sudoku — 200 desafios",
    shortTitle: "Sudoku",
    description: "200 desafios originais com dificuldade mista, para consultar no ecrã ou imprimir.",
    locale: "pt-PT",
    priceMinor: 200,
    sourceFile: "sudoku-200-desafios-pt.pdf",
    downloadName: "sudoku-200-desafios.pdf",
  },
  {
    skuCode: "MUSIC-L01-PT",
    slug: "teoria-musical-licao-1",
    title: "Teoria Musical — Lição 1: O som e as suas propriedades",
    shortTitle: "Teoria Musical — Lição 1",
    description: "Uma introdução ao som e às propriedades que permitem compreender a música.",
    locale: "pt-PT",
    priceMinor: 100,
    sourceFile: "teoria-musical-licao-1-pt.pdf",
    downloadName: "teoria-musical-licao-1.pdf",
  },
  {
    skuCode: "MUSIC-L02-PT",
    slug: "teoria-musical-licao-2",
    title: "Teoria Musical — Lição 2: As notas musicais e as oitavas",
    shortTitle: "Teoria Musical — Lição 2",
    description: "As notas musicais, a sua organização e a relação entre diferentes oitavas.",
    locale: "pt-PT",
    priceMinor: 100,
    sourceFile: "teoria-musical-licao-2-pt.pdf",
    downloadName: "teoria-musical-licao-2.pdf",
  },
] as const;

export function getProtectedDocument(skuCode: string): ProtectedDocument | undefined {
  return protectedDocuments.find((document) => document.skuCode === skuCode);
}

export function documentLibraryHref(skuCode: string): string | undefined {
  return getProtectedDocument(skuCode) ? `/library/documents/${encodeURIComponent(skuCode)}` : undefined;
}
