import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { isAccessToken } from '../../features/ids/token.ts';
import { resolveAccessToken } from '../../features/orders/guestAccess.ts';
import { getOrderByPublicId, listOrderItems } from '../../features/orders/db';
import { purgeProductCache } from '../../features/cache/purge';

export const prerender = false;

// POST /api/avaliacao — comentário do comprador, enviado do link do próprio pedido.
// Quem tem o link do pedido comprou: o pedido só existe depois de pago. Um
// comentário por produto por pedido (UNIQUE no banco); produto tem que estar no pedido.
export const POST: APIRoute = async ({ request, redirect }) => {
  const form = await request.formData();
  const token = String(form.get('token') ?? '');
  const productId = Number(form.get('produto'));
  const nota = Number(form.get('nota'));
  const nome = String(form.get('nome') ?? '').trim().slice(0, 60);
  const texto = String(form.get('texto') ?? '').trim().slice(0, 1000);
  const volta = (q: string) => redirect(`/order/${encodeURIComponent(token)}?${q}#avaliar`, 303);

  if (!isAccessToken(token)) return new Response('Not found', { status: 404 });
  const access = await resolveAccessToken(env.DB, token);
  const order = access ? await getOrderByPublicId(env.DB, access.order_public_id) : null;
  if (!order) return new Response('Not found', { status: 404 });
  if (!Number.isInteger(nota) || nota < 1 || nota > 5 || nome.length < 2 || texto.length < 3) return volta('avaliacao=incompleta');

  const items = await listOrderItems(env.DB, order.id);
  if (!items.some((i) => i.product_id === productId)) return volta('avaliacao=invalida');

  await env.DB.prepare(
    'INSERT OR IGNORE INTO avaliacoes (product_id, order_id, nome, nota, texto) VALUES (?, ?, ?, ?, ?)',
  )
    .bind(productId, order.id, nome, nota, texto)
    .run();

  const prod = await env.DB.prepare('SELECT public_id FROM products WHERE id = ?').bind(productId).first<{ public_id: string | null }>();
  try {
    await purgeProductCache([prod?.public_id]);
  } catch (e) {
    console.error('avaliação salva, cache não limpo:', e);
  }
  return volta('avaliacao=ok');
};
