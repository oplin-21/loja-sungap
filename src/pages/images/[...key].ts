import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { getStorage } from '../../features/storage';
import { localVariantKey, localVariantWidth } from '../../features/products/image';

export const prerender = false;

const IMMUTABLE = 'public, max-age=31536000, immutable';

// Serves product images from object storage (keys can contain slashes, hence the
// rest param). Keys are unique per upload, so responses are immutable.
//
// Cloudflare does NOT edge-cache Worker responses automatically, so without an
// explicit Cache API pass every request would re-fetch from R2 (the immutable
// header only helps the browser). We check caches.default first and store on a
// miss, so each colo fetches a given image from R2 once and serves the rest from
// the edge. `caches` is absent under `astro dev`, so the whole step is guarded.
export const GET: APIRoute = async ({ params, request, locals }) => {
  const key = params.key;
  if (!key) return new Response('Not found', { status: 404 });

  // Absent under `astro dev`; src/env.d.ts merges Cloudflare's `.default` onto
  // the browser CacheStorage surface used by Astro's DOM types.
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  if (cache) {
    const hit = await cache.match(request);
    if (hit) return hit;
  }

  const storage = getStorage();
  const width = localVariantWidth(key, new URL(request.url).searchParams.get('w'));

  // Cópia leve já pronta no R2: cada foto é convertida uma vez só por largura.
  const light = width ? await storage.get(localVariantKey(key, width)) : null;
  const obj = light ?? (await storage.get(key));
  if (!obj) return new Response('Not found', { status: 404 });

  if (width && !light && env.IMAGES) {
    try {
      const out = await env.IMAGES.input(obj.body)
        .transform({ width, fit: 'scale-down' })
        .output({ format: 'image/webp', quality: 82 });
      const bytes = await out.response().arrayBuffer();
      if (bytes.byteLength === 0) throw new Error('empty transform');
      const save = storage.put(localVariantKey(key, width), bytes, 'image/webp');
      if (locals.cfContext) locals.cfContext.waitUntil(save);
      else await save;
      const converted = new Response(bytes, {
        headers: { 'content-type': 'image/webp', 'cache-control': IMMUTABLE },
      });
      if (cache && locals.cfContext) {
        locals.cfContext.waitUntil(cache.put(request, converted.clone()));
      }
      return converted;
    } catch (error) {
      console.error(
        JSON.stringify({ event: 'image_light_failed', key, width, message: String(error) }),
      );
      // O corpo já foi consumido pela tentativa: lê de novo e entrega a original,
      // sem guardar por um ano a versão pesada no endereço da leve.
      const original = await storage.get(key);
      if (!original) return new Response('Not found', { status: 404 });
      return new Response(original.body, {
        headers: { 'content-type': original.contentType, 'cache-control': 'public, max-age=300' },
      });
    }
  }

  const response = new Response(obj.body, {
    headers: {
      'content-type': obj.contentType,
      'cache-control': width && !light ? 'public, max-age=300' : IMMUTABLE,
    },
  });

  // Store without blocking the response; waitUntil keeps the put alive after we
  // return. Only reachable in the Workers runtime (cache + cfContext both present).
  if (cache && locals.cfContext) {
    locals.cfContext.waitUntil(cache.put(request, response.clone()));
  }
  return response;
};
