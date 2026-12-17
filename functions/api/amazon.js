export async function onRequestGet(context) {
  const reqUrl = new URL(context.request.url);
  const target = (reqUrl.searchParams.get('url') || '').trim();
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*'
  };

  if (!target || !/^https?:\/\/(www\.)?(amazon\.(de|com|at)|amzn\.(eu|to))\//i.test(target)) {
    return new Response(JSON.stringify({ ok: false, error: 'Bitte eine gültige Amazon.de- oder amzn.eu-URL angeben.' }), { status: 400, headers });
  }

  try {
    const resp = await fetch(target, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
        'Accept-Language': 'de-DE,de;q=0.9,en;q=0.5',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      }
    });

    const finalUrl = resp.url || target;
    const html = await resp.text();
    const asinMatch = finalUrl.match(/(?:\/dp\/|\/gp\/product\/|\/product\/)([A-Z0-9]{10})/i) || html.match(/"asin"\s*:\s*"([A-Z0-9]{10})"/i);
    const asin = asinMatch ? asinMatch[1].toUpperCase() : '';

    // Detect Amazon bot/captcha page
    const blocked = /api-services-support@amazon\.com|Type the characters you see|Geben Sie die Zeichen ein/i.test(html);
    if (blocked) {
      return new Response(JSON.stringify({
        ok: false,
        blocked: true,
        asin,
        finalUrl,
        error: 'Amazon hat den direkten Server-Abruf blockiert. Nutze das 1-Klick-Lesezeichen oder kopiere den Text der Amazon-Seite.'
      }), { status: 200, headers });
    }

    const decode = (s) => (s || '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/\s+/g, ' ')
      .trim();

    const titleM = html.match(/id="productTitle"[^>]*>([\s\S]*?)<\/span>/i) || html.match(/<title>([\s\S]*?)<\/title>/i);
    let name = decode(titleM ? titleM[1] : '').replace(/\s*:\s*Amazon\.de.*$/i, '').trim();

    const brandM = html.match(/id="bylineInfo"[^>]*>([\s\S]*?)<\/a>/i);
    let brand = decode(brandM ? brandM[1] : '').replace(/^Besuche den\s+/i, '').replace(/-Store$/i, '').replace(/^Marke:\s*/i, '').trim();

    const bulletsBlock = html.match(/id="feature-bullets"[\s\S]*?<\/ul>/i);
    const bullets = [];
    if (bulletsBlock) {
      const liRx = /<span class="a-list-item">([\s\S]*?)<\/span>/gi;
      let m;
      while ((m = liRx.exec(bulletsBlock[0])) !== null) {
        const t = decode(m[1]);
        if (t && t.length > 8 && !/passt sicher|modellnummer/i.test(t)) bullets.push(t);
      }
    }

    const impBlock = html.match(/id="important-information"[\s\S]*?(?:<div id="prodDetails"|<div id="detailBullets|<\/div>\s*<\/div>\s*<\/div>)/i);
    const importantText = impBlock ? decode(impBlock[0]) : '';

    const ratingM = html.match(/(\d[.,]\d)\s*von\s*5\s*Sternen/i);
    const rating = ratingM ? ratingM[1].replace('.', ',') : '';
    const countM = html.match(/id="acrCustomerReviewText"[^>]*>([\s\S]*?)<\/span>/i);
    const reviewCount = decode(countM ? countM[1] : '').replace(/[^\d.]/g, '');

    const priceM = html.match(/class="a-offscreen"[^>]*>([\s\S]*?€[\s\S]*?)<\/span>/i);
    const price = decode(priceM ? priceM[1] : '');

    // Extract visible reviews if present
    const reviews = [];
    const revRx = /data-hook="review-body"[\s\S]*?<span>([\s\S]*?)<\/span>/gi;
    let rm;
    while ((rm = revRx.exec(html)) !== null && reviews.length < 5) {
      const rt = decode(rm[1]);
      if (rt && rt.length > 15) reviews.push({ author: 'Amazon-Kunde', rating: '', date: '', text: rt.slice(0, 320) });
    }

    return new Response(JSON.stringify({
      ok: true,
      asin,
      amazonUrl: asin ? `https://www.amazon.de/dp/${asin}` : finalUrl,
      name,
      brand,
      price,
      rating,
      reviewCount,
      description: bullets.join('\n• '),
      importantText,
      reviewComments: reviews
    }), { status: 200, headers });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String(err.message || err) }), { status: 500, headers });
  }
}
