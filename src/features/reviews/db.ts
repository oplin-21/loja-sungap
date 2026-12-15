import type { D1Database } from '@cloudflare/workers-types';

/** Comentário publicado, já no formato da vitrine (nome curto, sem e-mail). */
export interface Avaliacao {
  nome: string;
  nota: number;
  texto: string;
  data: string;
}

export interface ResumoAvaliacoes {
  total: number;
  media: number; // 0 quando não há comentários
  porNota: Record<1 | 2 | 3 | 4 | 5, number>;
  lista: Avaliacao[];
}

/** "Mariana Souza Lima" → "Mariana S." — o comprador não fica exposto por inteiro. */
export function nomeCurto(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return 'Cliente';
  const primeiro = partes[0]!.slice(0, 30);
  return partes.length > 1 ? `${primeiro} ${partes[partes.length - 1]![0]!.toUpperCase()}.` : primeiro;
}

export async function resumoAvaliacoes(db: D1Database, productId: number, limite = 20): Promise<ResumoAvaliacoes> {
  const [agg, rows] = await Promise.all([
    db
      .prepare('SELECT nota, COUNT(*) AS n FROM avaliacoes WHERE product_id = ? AND oculto = 0 GROUP BY nota')
      .bind(productId)
      .all<{ nota: number; n: number }>(),
    db
      .prepare(
        'SELECT nome, nota, texto, criado_em FROM avaliacoes WHERE product_id = ? AND oculto = 0 ORDER BY criado_em DESC LIMIT ?',
      )
      .bind(productId, limite)
      .all<{ nome: string; nota: number; texto: string; criado_em: string }>(),
  ]);
  const porNota = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } as ResumoAvaliacoes['porNota'];
  let total = 0;
  let soma = 0;
  for (const r of agg.results ?? []) {
    const k = r.nota as 1 | 2 | 3 | 4 | 5;
    porNota[k] = r.n;
    total += r.n;
    soma += r.n * r.nota;
  }
  return {
    total,
    media: total ? Math.round((soma / total) * 10) / 10 : 0,
    porNota,
    lista: (rows.results ?? []).map((r) => ({
      nome: nomeCurto(r.nome),
      nota: r.nota,
      texto: r.texto,
      data: r.criado_em.slice(0, 10).split('-').reverse().join('/'),
    })),
  };
}

/** Produtos do pedido que ainda não foram comentados (para o formulário do pedido). */
export async function produtosJaAvaliados(db: D1Database, orderId: number): Promise<Set<number>> {
  const r = await db
    .prepare('SELECT product_id FROM avaliacoes WHERE order_id = ?')
    .bind(orderId)
    .all<{ product_id: number }>();
  return new Set((r.results ?? []).map((x) => x.product_id));
}

/** Percentual de desconto no Pix (0 = desligado). Guardado em settings.desconto_pix. */
export async function descontoPix(db: D1Database): Promise<number> {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'desconto_pix'").first<{ value: string }>();
  const n = Number(r?.value ?? 0);
  return Number.isFinite(n) && n > 0 && n < 50 ? n : 0;
}
