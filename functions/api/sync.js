const CORS_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'no-store, no-cache, must-revalidate'
};

function jsonResp(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: CORS_HEADERS });
}

function validateKey(key) {
  return typeof key === 'string' && /^[a-f0-9]{32,64}$/i.test(key.trim());
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestGet(context) {
  const kv = context.env && context.env.VITALPLAN_KV;
  const reqUrl = new URL(context.request.url);
  const ping = reqUrl.searchParams.get('ping');

  if (!kv) {
    return jsonResp({
      ok: false,
      notConfigured: true,
      error: 'Cloudflare KV-Speicher (VITALPLAN_KV) ist noch nicht verbunden.'
    });
  }

  if (ping === '1') {
    return jsonResp({ ok: true, configured: true });
  }

  const key = (reqUrl.searchParams.get('key') || '').trim().toLowerCase();
  if (!validateKey(key)) {
    return jsonResp({ ok: false, error: 'Ungültiger Sync-Schlüssel.' }, 400);
  }

  const kvKey = 'vp_sync_' + key;
  try {
    const raw = await kv.get(kvKey);
    if (!raw) {
      return jsonResp({ ok: true, configured: true, exists: false, revision: 0 });
    }
    const rec = JSON.parse(raw);
    const metaOnly = reqUrl.searchParams.get('meta') === '1';
    if (metaOnly) {
      return jsonResp({
        ok: true,
        configured: true,
        exists: true,
        revision: rec.revision || 1,
        updatedAt: rec.updatedAt || '',
        updatedBy: rec.updatedBy || '',
        deviceLabel: rec.deviceLabel || '',
        productCount: rec.productCount ?? null
      });
    }
    return jsonResp({
      ok: true,
      configured: true,
      exists: true,
      revision: rec.revision || 1,
      updatedAt: rec.updatedAt || '',
      updatedBy: rec.updatedBy || '',
      deviceLabel: rec.deviceLabel || '',
      productCount: rec.productCount ?? null,
      encrypted: !!rec.encrypted,
      data: rec.data
    });
  } catch (err) {
    return jsonResp({ ok: false, error: 'Fehler beim Lesen aus Cloudflare KV: ' + String(err.message || err) }, 500);
  }
}

export async function onRequestPost(context) {
  const kv = context.env && context.env.VITALPLAN_KV;
  if (!kv) {
    return jsonResp({
      ok: false,
      notConfigured: true,
      error: 'Cloudflare KV-Speicher (VITALPLAN_KV) ist noch nicht verbunden.'
    });
  }

  let body;
  try {
    body = await context.request.json();
  } catch (e) {
    return jsonResp({ ok: false, error: 'Ungültiges JSON-Datenpaket.' }, 400);
  }

  const key = String(body.key || '').trim().toLowerCase();
  if (!validateKey(key)) {
    return jsonResp({ ok: false, error: 'Ungültiger Sync-Schlüssel.' }, 400);
  }
  if (!body.data) {
    return jsonResp({ ok: false, error: 'Keine Nutzdaten im Sync-Paket.' }, 400);
  }

  const kvKey = 'vp_sync_' + key;
  const force = !!body.force;
  const baseRevision = Number(body.baseRevision || 0);

  try {
    const rawExisting = await kv.get(kvKey);
    const existing = rawExisting ? JSON.parse(rawExisting) : null;
    const currentRev = existing ? Number(existing.revision || 1) : 0;

    // Optimistic concurrency: if cloud moved ahead and this isn't a forced master push, return cloud record for smart merge
    if (!force && existing && currentRev > baseRevision) {
      return jsonResp({
        ok: false,
        conflict: true,
        revision: currentRev,
        updatedAt: existing.updatedAt || '',
        updatedBy: existing.updatedBy || '',
        deviceLabel: existing.deviceLabel || '',
        productCount: existing.productCount ?? null,
        encrypted: !!existing.encrypted,
        data: existing.data
      });
    }

    const nextRevision = currentRev + 1;
    const nowIso = new Date().toISOString();
    const record = {
      revision: nextRevision,
      updatedAt: nowIso,
      updatedBy: String(body.deviceId || '').slice(0, 64),
      deviceLabel: String(body.deviceLabel || 'Gerät').slice(0, 40),
      productCount: typeof body.productCount === 'number' ? body.productCount : null,
      encrypted: !!body.encrypted,
      data: body.data
    };

    await kv.put(kvKey, JSON.stringify(record));
    return jsonResp({
      ok: true,
      revision: nextRevision,
      updatedAt: nowIso
    });
  } catch (err) {
    return jsonResp({ ok: false, error: 'Fehler beim Speichern in Cloudflare KV: ' + String(err.message || err) }, 500);
  }
}
