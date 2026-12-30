import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import { generatePublicId } from '../ids/publicId';
import { htmlParaMarkdown, numeroOuNulo, reaisParaCentavos, rotuloGrade, slugify } from './texto';

/**
 * Sincronização do catálogo Olist → loja. SOMENTE LEITURA no Olist: nenhuma
 * chamada aqui grava nada lá (regra do dono — escrita no Olist só sob comando).
 *
 * Roda aos poucos, numa máquina de estados guardada no settings:
 *   listar   → percorre produtos.pesquisa e enche olist_fila (pais, simples e variações)
 *   detalhar → produto.obter de cada pai/simples; entra na loja só se a marca bater
 *   estoque  → produto.obter.estoque em ciclo, do item conferido há mais tempo
 * A cada 24 h a listagem recomeça para pegar produto novo e preço alterado.
 *
 * Teto de chamadas por rodada: o limite da API é POR CONTA e o PCP usa a mesma.
 */
const API = 'https://api.tiny.com.br/api2';
const LISTAR_PAGINAS_POR_RODADA = 4;
const DETALHAR_POR_RODADA = 8;
const ESTOQUE_POR_RODADA = 30;
const RELISTAR_HORAS = 24;
const MAX_IMAGENS = 6;

export interface EstadoSync {
  fase: 'listar' | 'detalhar' | 'estoque';
  pagina: number;
  listado_em: string | null;
  ultima_rodada: string | null;
  ultimo_erro: string | null;
  importados: number;
}

const ESTADO_INICIAL: EstadoSync = {
  fase: 'listar',
  pagina: 1,
  listado_em: null,
  ultima_rodada: null,
  ultimo_erro: null,
  importados: 0,
};

export class ErroOlist extends Error {}

export async function chamar(token: string, endpoint: string, params: Record<string, string> = {}) {
  const body = new URLSearchParams({ token, formato: 'json', ...params });
  const res = await fetch(`${API}/${endpoint}.php`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  const texto = await res.text();
  if (res.status === 429) throw new ErroOlist(`Olist ${endpoint}: limite de chamadas excedido`);
  if (!res.ok) throw new ErroOlist(`Olist ${endpoint} respondeu ${res.status}`);
  let j: { retorno?: Record<string, unknown> };
  try {
    j = JSON.parse(texto);
  } catch {
    throw new ErroOlist(`Olist ${endpoint}: resposta ilegível`);
  }
  const r = j.retorno ?? {};
  if (r.status !== 'OK') {
    const doRegistro = (r.registros as { registro?: { erros?: { erro?: string }[]; codigo_erro?: unknown } }[] | undefined)
      ?.flatMap((x) => [
        ...(x.registro?.erros ?? []).map((e) => e.erro),
        x.registro?.codigo_erro ? `código ${x.registro.codigo_erro}` : undefined,
      ])
      .filter(Boolean);
    const erros = [...((r.erros as { erro?: string }[] | undefined)?.map((e) => e.erro) ?? []), ...(doRegistro ?? [])]
      .filter(Boolean)
      .join('; ');
    // codigo_erro 20 = "a consulta não retornou registros" — não é falha.
    if (String(r.codigo_erro) === '20') return { ...r, vazio: true };
    throw new ErroOlist(`Olist ${endpoint}: ${erros || r.codigo_erro || 'erro'}`);
  }
  return r;
}

export async function lerEstado(db: D1Database): Promise<EstadoSync> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'olist_sync'").first<{ value: string }>();
  if (!row) return { ...ESTADO_INICIAL };
  try {
    return { ...ESTADO_INICIAL, ...(JSON.parse(row.value) as Partial<EstadoSync>) };
  } catch {
    return { ...ESTADO_INICIAL };
  }
}

async function gravarEstado(db: D1Database, e: EstadoSync): Promise<void> {
  await db
    .prepare("INSERT INTO settings(key, value) VALUES('olist_sync', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(JSON.stringify(e))
    .run();
}

/* ---------------------------------------------------------------- listar */

async function listar(db: D1Database, token: string, e: EstadoSync): Promise<void> {
  for (let i = 0; i < LISTAR_PAGINAS_POR_RODADA; i++) {
    const r = await chamar(token, 'produtos.pesquisa', { pagina: String(e.pagina), situacao: 'A' });
    const produtos = ((r.produtos as { produto: Record<string, unknown> }[] | undefined) ?? []).map((p) => p.produto);
    const stmts = produtos.map((p) =>
      db
        .prepare(
          `INSERT INTO olist_fila (olist_id, tipo, nome, codigo, preco_cents, gtin, estado, atualizado)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'novo', datetime('now'))
           ON CONFLICT(olist_id) DO UPDATE SET
             nome = excluded.nome, codigo = excluded.codigo, preco_cents = excluded.preco_cents,
             gtin = excluded.gtin, atualizado = excluded.atualizado,
             -- relistagem diária: pai/simples volta para "novo" para reler detalhes
             estado = CASE WHEN olist_fila.tipo IN ('P','N') AND olist_fila.estado <> 'ignorado' THEN 'novo' ELSE olist_fila.estado END`,
        )
        .bind(
          String(p.id),
          String(p.tipoVariacao ?? 'N'),
          String(p.nome ?? ''),
          String(p.codigo ?? ''),
          reaisParaCentavos(p.preco_promocional && Number(p.preco_promocional) > 0 ? p.preco_promocional : p.preco),
          String(p.gtin ?? '') || null,
        ),
    );
    if (stmts.length) await db.batch(stmts);
    // Variação já na loja: atualiza preço e EAN direto, sem esperar o pai ser relido.
    const variacoes = produtos.filter((p) => p.tipoVariacao === 'V');
    if (variacoes.length) {
      await db.batch(
        variacoes.map((p) =>
          db
            .prepare('UPDATE product_variants SET price_cents = ?, gtin = COALESCE(?, gtin) WHERE olist_id = ?')
            .bind(
              reaisParaCentavos(p.preco_promocional && Number(p.preco_promocional) > 0 ? p.preco_promocional : p.preco),
              String(p.gtin ?? '') || null,
              String(p.id),
            ),
        ),
      );
    }
    const total = Number(r.numero_paginas ?? 1);
    if (r.vazio || e.pagina >= total) {
      e.fase = 'detalhar';
      e.pagina = 1;
      e.listado_em = new Date().toISOString();
      return;
    }
    e.pagina += 1;
  }
}

/* -------------------------------------------------------------- detalhar */

async function copiarImagem(db: D1Database, bucket: R2Bucket, url: string): Promise<string | null> {
  const ja = await db.prepare('SELECT image_key FROM olist_imagens WHERE url = ?').bind(url).first<{ image_key: string }>();
  if (ja) return ja.image_key;
  const res = await fetch(url);
  if (!res.ok) return null;
  const tipo = res.headers.get('content-type') ?? 'image/jpeg';
  if (!/^image\/(jpeg|png|webp|gif)/.test(tipo)) return null;
  const dados = await res.arrayBuffer();
  if (dados.byteLength > 8 * 1024 * 1024) return null;
  const ext = tipo.includes('png') ? 'png' : tipo.includes('webp') ? 'webp' : tipo.includes('gif') ? 'gif' : 'jpg';
  const key = `products/olist-${crypto.randomUUID()}.${ext}`;
  await bucket.put(key, dados, {
    httpMetadata: { contentType: tipo, cacheControl: 'public, max-age=31536000, immutable' },
  });
  const nome = decodeURIComponent(url.split('/').pop() ?? 'imagem');
  await db.batch([
    db
      .prepare(
        'INSERT INTO media (image_key, original_name, mime_type, size_bytes, public_id) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(key, nome.slice(0, 120), tipo, dados.byteLength, generatePublicId('media')),
    db.prepare('INSERT INTO olist_imagens (url, image_key) VALUES (?, ?)').bind(url, key),
  ]);
  return key;
}

async function slugLivre(db: D1Database, base: string, olistId: string): Promise<string> {
  const s = slugify(base) || `produto-${olistId}`;
  const usado = await db
    .prepare('SELECT 1 FROM products WHERE slug = ? AND (olist_id IS NULL OR olist_id <> ?)')
    .bind(s, olistId)
    .first();
  return usado ? `${s}-${olistId}`.slice(0, 100) : s;
}

async function detalhar(
  db: D1Database,
  bucket: R2Bucket,
  token: string,
  marca: string,
  currency: string,
  e: EstadoSync,
): Promise<void> {
  const { results } = await db
    .prepare(
      `SELECT olist_id, preco_cents, estado, origem FROM olist_fila
        WHERE tipo IN ('P','N') AND (estado = 'enviado' OR (estado = 'novo' AND (? <> '' OR origem = 'aviso')))
        ORDER BY estado = 'enviado' DESC, olist_id LIMIT ?`,
    )
    .bind(marca, DETALHAR_POR_RODADA)
    .all<{ olist_id: string; preco_cents: number; estado: string; origem: string | null }>();
  if (!results.length) {
    e.fase = 'estoque';
    return;
  }
  for (const item of results) {
    try {
      const r = await chamar(token, 'produto.obter', { id: item.olist_id });
      const p = (r.produto ?? {}) as Record<string, unknown>;
      const marcaProduto = String(p.marca ?? '').trim().toLowerCase();
      // Enviado pelo Olist ("Enviar para o e-commerce") entra sem filtro de marca.
      const escolhido =
        item.estado === 'enviado' || item.origem === 'aviso' || (!!marca && marcaProduto === marca.toLowerCase());
      const entra = escolhido && reaisParaCentavos(p.preco) > 0;
      if (!entra) {
        await db.prepare("UPDATE olist_fila SET estado = 'ignorado' WHERE olist_id = ?").bind(item.olist_id).run();
        // Produto que estava na loja e trocou de marca ou zerou o preço: sai de vitrine.
        await db.prepare('UPDATE products SET active = 0 WHERE olist_id = ?').bind(item.olist_id).run();
        continue;
      }
      await gravarProduto(db, bucket, p, currency, token);
      await db.prepare("UPDATE olist_fila SET estado = 'ok' WHERE olist_id = ?").bind(item.olist_id).run();
      e.importados += 1;
    } catch (err) {
      await db
        .prepare("UPDATE olist_fila SET tentativas = tentativas + 1, estado = CASE WHEN tentativas >= 2 THEN 'erro' ELSE estado END WHERE olist_id = ?")
        .bind(item.olist_id)
        .run();
      if (err instanceof ErroOlist && /bloquead|excedid|limite/i.test(err.message)) throw err;
      e.ultimo_erro = `${item.olist_id}: ${(err as Error).message}`.slice(0, 300);
    }
  }
}

async function gravarProduto(db: D1Database, bucket: R2Bucket, p: Record<string, unknown>, currency: string, token: string) {
  const olistId = String(p.id);
  const nome = String(p.nome ?? '').trim();
  const precoCents = reaisParaCentavos(
    p.preco_promocional && Number(p.preco_promocional) > 0 ? p.preco_promocional : p.preco,
  );
  // O campo "obs" do Olist é anotação interna (já guardou preço de compra): nunca vai para a loja.
  // Sem descrição no Olist, fica valendo a que estiver escrita na loja.
  const descricao = htmlParaMarkdown(String(p.descricao_complementar ?? ''));
  const pesoKg = numeroOuNulo(p.peso_bruto) ?? numeroOuNulo(p.peso_liquido);
  const pesoGramas = pesoKg ? Math.round(pesoKg * 1000) : null;
  const variacoes = (p.variacoes as { variacao: Record<string, unknown> }[] | '' | undefined) || [];
  const grupo = variacoes.length ? rotuloGrade(variacoes[0].variacao.grade).grupo : null;

  const existente = await db
    .prepare('SELECT id, slug FROM products WHERE olist_id = ?')
    .bind(olistId)
    .first<{ id: number; slug: string }>();
  const slug = existente?.slug ?? (await slugLivre(db, String(p.slug ?? '') || nome, olistId));

  let productId: number;
  const campos = [
    nome, descricao, precoCents, currency, pesoGramas, String(p.codigo ?? '') || null,
    String(p.gtin ?? '') || null, String(p.marca ?? '') || null,
    numeroOuNulo(p.comprimentoEmbalagem), numeroOuNulo(p.larguraEmbalagem), numeroOuNulo(p.alturaEmbalagem),
    grupo,
  ];
  if (existente) {
    productId = existente.id;
    await db
      .prepare(
        `UPDATE products SET name = ?, description = COALESCE(NULLIF(?, ''), description), price_cents = ?, currency = ?, weight_grams = ?, sku = ?,
           gtin = ?, brand = ?, length_cm = ?, width_cm = ?, height_cm = ?, variant_label = ?,
           active = ?, olist_synced_at = datetime('now')
         WHERE id = ?`,
      )
      .bind(...campos, String(p.situacao ?? 'A') === 'I' ? 0 : 1, productId)
      .run();
  } else {
    const row = await db
      .prepare(
        `INSERT INTO products (name, description, price_cents, currency, weight_grams, sku, gtin, brand,
           length_cm, width_cm, height_cm, variant_label, slug, stock, active, requires_shipping, olist_id,
           public_id, olist_synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, 1, ?, ?, datetime('now'))
         RETURNING id`,
      )
      .bind(...campos, slug, olistId, generatePublicId('product'))
      .first<{ id: number }>();
    productId = row!.id;
  }

  // Imagens: copia para o R2 só na primeira vez (galeria vazia).
  const temImagem = await db.prepare('SELECT 1 FROM product_images WHERE product_id = ?').bind(productId).first();
  if (!temImagem) {
    const urls = [
      ...((p.anexos as { anexo: string }[] | undefined) ?? []).map((a) => a.anexo),
      ...((p.imagens_externas as { imagem_externa?: { url?: string } }[] | undefined) ?? [])
        .map((i) => i.imagem_externa?.url ?? ''),
    ].filter((u) => /^https:\/\//.test(u)).slice(0, MAX_IMAGENS);
    let posicao = 0;
    for (const url of urls) {
      const key = await copiarImagem(db, bucket, url);
      if (!key) continue;
      await db
        .prepare('INSERT INTO product_images (product_id, image_key, position, public_id) VALUES (?, ?, ?, ?)')
        .bind(productId, key, posicao, generatePublicId('productImage'))
        .run();
      if (posicao === 0) await db.prepare('UPDATE products SET image_key = ? WHERE id = ?').bind(key, productId).run();
      posicao += 1;
    }
  }

  // Variações: uma por variação do Olist; preço e EAN vêm da fila (listagem).
  for (const [i, v] of variacoes.map((x) => x.variacao).entries()) {
    const vid = String(v.id);
    const fila = await db
      .prepare('SELECT preco_cents, gtin FROM olist_fila WHERE olist_id = ?')
      .bind(vid)
      .first<{ preco_cents: number; gtin: string | null }>();
    const preco = fila?.preco_cents || reaisParaCentavos(
      v.preco_promocional && Number(v.preco_promocional) > 0 ? v.preco_promocional : v.preco,
    );
    const { rotulo } = rotuloGrade(v.grade);
    const ja = await db.prepare('SELECT id FROM product_variants WHERE olist_id = ?').bind(vid).first<{ id: number }>();
    if (ja) {
      await db
        .prepare('UPDATE product_variants SET label = ?, price_cents = ?, sku = ?, gtin = ?, position = ?, active = 1 WHERE id = ?')
        .bind(rotulo || String(v.codigo ?? vid), preco, String(v.codigo ?? '') || null, fila?.gtin ?? (String(v.gtin ?? '') || null), i, ja.id)
        .run();
    } else {
      await db
        .prepare(
          `INSERT INTO product_variants (product_id, label, price_cents, stock, sku, position, olist_id, gtin, public_id)
           VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)`,
        )
        .bind(productId, rotulo || String(v.codigo ?? vid), preco, String(v.codigo ?? '') || null, i, vid,
          fila?.gtin ?? (String(v.gtin ?? '') || null), generatePublicId('variant'))
        .run();
    }
  }
  // Foto cadastrada direto na variação do Olist: o aviso de produto nem sempre chega,
  // então a cor ainda sem foto é lida no próprio Olist (teto de 6 leituras por rodada).
  const semFoto = await db
    .prepare(
      `SELECT v.olist_id FROM product_variants v
        WHERE v.product_id = ? AND v.active = 1 AND v.image_id IS NULL AND v.olist_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM olist_var_imagens vi WHERE vi.olist_id = v.olist_id)
        ORDER BY v.position LIMIT 6`,
    )
    .bind(productId)
    .all<{ olist_id: string }>();
  for (const { olist_id } of semFoto.results ?? []) {
    try {
      const rv = await chamar(token, 'produto.obter', { id: olist_id });
      const pv = (rv.produto ?? {}) as Record<string, unknown>;
      const urls = [
        ...((pv.anexos as { anexo: string }[] | undefined) ?? []).map((a) => a.anexo),
        ...((pv.imagens_externas as { imagem_externa?: { url?: string } }[] | undefined) ?? [])
          .map((i) => i.imagem_externa?.url ?? ''),
      ].filter((u) => /^https:\/\//.test(u));
      for (const [pos, url] of urls.slice(0, 3).entries()) {
        await db
          .prepare('INSERT INTO olist_var_imagens (olist_id, pos, url) VALUES (?, ?, ?) ON CONFLICT(olist_id, pos) DO UPDATE SET url = excluded.url')
          .bind(olist_id, pos, url)
          .run();
      }
    } catch {
      /* fica para a próxima rodada */
    }
  }
  await fotosDasVariacoes(db, bucket, productId);
  await categoriaPeloNome(db, productId, nome);
  // Produto sem cores: marca como "estoque ainda não conferido" para entrar
  // primeiro na próxima conferência (senão espera a fila toda como esgotado).
  if (!variacoes.length) {
    await db.prepare('UPDATE products SET olist_synced_at = NULL WHERE id = ?').bind(productId).run();
  }
  // Variação que sumiu do Olist sai da vitrine.
  if (variacoes.length) {
    const ids = variacoes.map((x) => String(x.variacao.id));
    await db
      .prepare(
        `UPDATE product_variants SET active = 0 WHERE product_id = ? AND olist_id IS NOT NULL
           AND olist_id NOT IN (${ids.map(() => '?').join(',')})`,
      )
      .bind(productId, ...ids)
      .run();
    // Preço da vitrine = menor preço entre as cores (evita card com um preço e página com outro).
    await db
      .prepare(
        `UPDATE products SET price_cents = COALESCE((SELECT MIN(price_cents) FROM product_variants
            WHERE product_id = ? AND active = 1 AND price_cents > 0), price_cents) WHERE id = ?`,
      )
      .bind(productId, productId)
      .run();
  }
}

/** Fotos de cor que ficaram para depois (teto de 12 por vez): um produto por rodada. */
async function fotosPendentes(db: D1Database, bucket: R2Bucket): Promise<void> {
  const p = await db
    .prepare(
      `SELECT v.product_id AS id FROM product_variants v
         JOIN olist_var_imagens vi ON vi.olist_id = v.olist_id AND vi.pos = 0
        WHERE v.active = 1 AND v.image_id IS NULL LIMIT 1`,
    )
    .first<{ id: number }>();
  if (p) await fotosDasVariacoes(db, bucket, p.id);
}

/**
 * Categoria pelo nome (regras em settings.olist_categorias): "Cadeira" → Cadeiras
 * de Praia etc. Só acrescenta; categoria posta à mão no admin nunca é tirada.
 */
async function categoriaPeloNome(db: D1Database, productId: number, nome: string): Promise<void> {
  const bruto = (await db.prepare("SELECT value FROM settings WHERE key = 'olist_categorias'").first<{ value: string }>())?.value;
  if (!bruto) return;
  let regras: { palavra?: string; categoria?: string }[] = [];
  try {
    regras = JSON.parse(bruto);
  } catch {
    return;
  }
  const alvo = nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  for (const r of regras) {
    const palavra = String(r.palavra ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    if (!palavra || !r.categoria || !alvo.includes(palavra)) continue;
    await db
      .prepare('INSERT OR IGNORE INTO product_categories (product_id, category_id) SELECT ?, id FROM categories WHERE slug = ?')
      .bind(productId, r.categoria)
      .run();
  }
}

/**
 * Fotos por variação (aviso do Olist): cada cor ganha a sua foto, e o produto
 * sem foto própria usa a da primeira variação. Copia só o que ainda falta.
 */
async function fotosDasVariacoes(db: D1Database, bucket: R2Bucket, productId: number): Promise<void> {
  const { results } = await db
    .prepare(
      `SELECT v.id AS vid, v.image_id, vi.url FROM product_variants v
         JOIN olist_var_imagens vi ON vi.olist_id = v.olist_id AND vi.pos = 0
        WHERE v.product_id = ? AND v.active = 1 AND v.image_id IS NULL
        ORDER BY v.position`,
    )
    .bind(productId)
    .all<{ vid: number; image_id: number | null; url: string }>();
  if (!results.length) return;
  let posicao =
    (await db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM product_images WHERE product_id = ?').bind(productId).first<{ p: number }>())?.p ?? 0;
  for (const r of results.slice(0, 12)) { // teto por rodada; o resto entra na próxima
    const key = await copiarImagem(db, bucket, r.url);
    if (!key) continue;
    const img = await db
      .prepare('INSERT INTO product_images (product_id, image_key, position, public_id) VALUES (?, ?, ?, ?) RETURNING id')
      .bind(productId, key, posicao, generatePublicId('productImage'))
      .first<{ id: number }>();
    if (img) await db.prepare('UPDATE product_variants SET image_id = ? WHERE id = ?').bind(img.id, r.vid).run();
    await db.prepare('UPDATE products SET image_key = COALESCE(image_key, ?) WHERE id = ?').bind(key, productId).run();
    posicao += 1;
  }
}

/* --------------------------------------------------------------- estoque */

async function estoque(db: D1Database, token: string): Promise<void> {
  // Item (variação ou produto simples) conferido há mais tempo primeiro.
  const { results } = await db
    .prepare(
      `SELECT t, id, olist_id FROM (
         SELECT 'v' AS t, v.id, v.olist_id, v.stock_checked_at AS c FROM product_variants v
           JOIN products p ON p.id = v.product_id WHERE v.olist_id IS NOT NULL AND v.active = 1
         UNION ALL
         SELECT 'p' AS t, p.id, p.olist_id, p.olist_synced_at AS c FROM products p
           WHERE p.olist_id IS NOT NULL AND p.variant_label IS NULL
       ) ORDER BY c IS NOT NULL, c LIMIT ?`,
    )
    .bind(ESTOQUE_POR_RODADA)
    .all<{ t: 'v' | 'p'; id: number; olist_id: string }>();
  for (const it of results) {
    const r = await chamar(token, 'produto.obter.estoque', { id: it.olist_id });
    const prod = (r.produto ?? {}) as { saldo?: number; saldoReservado?: number };
    const disponivel = Math.max(0, Math.floor(Number(prod.saldo ?? 0) - Number(prod.saldoReservado ?? 0)));
    if (it.t === 'v') {
      await db
        .prepare("UPDATE product_variants SET stock = ?, stock_checked_at = datetime('now') WHERE id = ?")
        .bind(disponivel, it.id)
        .run();
      // Produto com cores: o saldo do produto é a soma das cores (vitrine mostra "esgotado" pelo produto).
      await db
        .prepare(
          `UPDATE products SET stock = (SELECT COALESCE(SUM(stock), 0) FROM product_variants WHERE product_id = products.id AND active = 1)
            WHERE id = (SELECT product_id FROM product_variants WHERE id = ?)`,
        )
        .bind(it.id)
        .run();
    } else {
      await db
        .prepare("UPDATE products SET stock = ?, olist_synced_at = datetime('now') WHERE id = ?")
        .bind(disponivel, it.id)
        .run();
    }
  }
}

/* ----------------------------------------------------------------- rodada */

/**
 * Uma rodada da sincronização. Chamada pelo cron (a cada 5 min) e pelo botão
 * "Sincronizar agora" do admin. Nunca lança: o erro fica registrado no estado.
 */
export async function rodadaOlist(
  db: D1Database,
  bucket: R2Bucket,
  token: string,
  marca: string,
  currency: string,
): Promise<EstadoSync> {
  const e = await lerEstado(db);
  try {
    if (
      marca &&
      e.fase !== 'listar' &&
      (!e.listado_em || Date.now() - Date.parse(e.listado_em) > RELISTAR_HORAS * 3600_000)
    ) {
      e.fase = 'listar';
      e.pagina = 1;
    }
    // Sem marca (modelo Nuvemshop) não há relistagem: uma vez por dia os produtos já
    // na loja são relidos no Olist para trazer foto, nome e medida alterados lá.
    if (!marca && (!e.listado_em || Date.now() - Date.parse(e.listado_em) > RELISTAR_HORAS * 3600_000)) {
      await db.prepare("UPDATE olist_fila SET estado = 'enviado' WHERE estado = 'ok' AND tipo IN ('P','N')").run();
      e.listado_em = new Date().toISOString();
    }
    // Produto enviado pelo Olist passa na frente de tudo.
    const enviado = await db
      .prepare("SELECT 1 FROM olist_fila WHERE estado = 'enviado' AND tipo IN ('P','N') LIMIT 1")
      .first();
    if (enviado) e.fase = 'detalhar';
    // Sem marca configurada, a loja só traz o que o Olist enviar (modelo Nuvemshop).
    else if (!marca && e.fase === 'listar') e.fase = 'estoque';
    if (e.fase === 'listar') await listar(db, token, e);
    else if (e.fase === 'detalhar') {
      await detalhar(db, bucket, token, marca, currency, e);
      // Produto recém-chegado não pode ficar "esgotado" esperando a vez do estoque:
      // toda rodada também confere estoque (os ainda não conferidos vêm primeiro).
      await estoque(db, token);
    } else await estoque(db, token);
    await fotosPendentes(db, bucket);
    if (e.fase !== 'detalhar') e.ultimo_erro = null;
  } catch (err) {
    e.ultimo_erro = (err as Error).message.slice(0, 300);
  }
  e.ultima_rodada = new Date().toISOString();
  await gravarEstado(db, e);
  return e;
}
