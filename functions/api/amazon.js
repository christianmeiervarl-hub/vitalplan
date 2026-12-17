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
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept-Language': 'de-DE,de;q=0.9,en-US;q=0.5,en;q=0.3',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
      }
    });

    const finalUrl = resp.url || target;
    const html = await resp.text();
    const asinMatch = finalUrl.match(/(?:\/dp\/|\/gp\/product\/|\/product\/)([B0-9][A-Z0-9]{9})/i)
      || html.match(/"asin"\s*:\s*"([B0-9][A-Z0-9]{9})"/i);
    const asin = asinMatch ? asinMatch[1].toUpperCase() : '';

    const blocked = /api-services-support@amazon\.com|Type the characters you see|Geben Sie die Zeichen ein|validateCaptcha/i.test(html);
    if (blocked) {
      return new Response(JSON.stringify({
        ok: false,
        blocked: true,
        asin,
        finalUrl: asin ? `https://www.amazon.de/dp/${asin}` : finalUrl,
        error: 'Amazon blockiert direkte Server-Abrufe per CAPTCHA. Nutze das 1-Klick-Lesezeichen auf der offenen Amazon-Seite oder kopiere den Seitentext.'
      }), { status: 200, headers });
    }

    const decode = (s) => (s || '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n\s*\n+/g, '\n')
      .trim();

    const titleM = html.match(/id="productTitle"[^>]*>([\s\S]*?)<\/span>/i) || html.match(/<title>([\s\S]*?)<\/title>/i);
    const name = decode(titleM ? titleM[1] : '').replace(/\s*:\s*Amazon\.de.*$/i, '').trim();

    const brandM = html.match(/id="bylineInfo"[^>]*>([\s\S]*?)<\/a>/i);
    const brand = decode(brandM ? brandM[1] : '').replace(/^Besuche den\s+/i, '').replace(/-Store$/i, '').replace(/^Marke:\s*/i, '').trim();

    const priceM = html.match(/id="corePriceDisplay_desktop_feature_div"[\s\S]*?class="a-offscreen"[^>]*>([\s\S]*?€[\s\S]*?)<\/span>/i)
      || html.match(/class="a-offscreen"[^>]*>([\s\S]*?€[\s\S]*?)<\/span>/i);
    const price = decode(priceM ? priceM[1] : '');

    const unitPriceM = html.match(/class="[^"]*pricePerUnit[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
    const unitPrice = decode(unitPriceM ? unitPriceM[1] : '');

    const imgM = html.match(/id="landingImage"[^>]*src="([^"]+)"/i) || html.match(/"hiRes"\s*:\s*"([^"]+)"/i);
    const imageUrl = imgM ? imgM[1] : '';

    const bulletsBlock = html.match(/id="feature-bullets"[\s\S]*?<\/ul>/i);
    const bullets = [];
    if (bulletsBlock) {
      const liRx = /<span class="a-list-item">([\s\S]*?)<\/span>/gi;
      let m;
      while ((m = liRx.exec(bulletsBlock[0])) !== null) {
        const t = decode(m[1]);
        if (t && t.length > 8 && !/passt sicher|modellnummer/i.test(t)) bullets.push('• ' + t);
      }
    }

    // Extract Key-Value Specs from overview & technical tables
    const specs = {};
    const tableBlocks = [
      html.match(/id="productOverview_feature_div"[\s\S]*?<\/table>/i)?.[0] || '',
      html.match(/id="productDetails_techSpec_section_1"[\s\S]*?<\/table>/i)?.[0] || '',
      html.match(/id="productDetails_detailBullets_sections1"[\s\S]*?<\/table>/i)?.[0] || ''
    ].join('\n');
    const trRx = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    let trm;
    while ((trm = trRx.exec(tableBlocks)) !== null) {
      const cells = [...trm[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(c => decode(c[1]));
      if (cells.length >= 2 && cells[0] && cells[1] && cells[0].length < 50 && cells[1].length < 220) {
        specs[cells[0].replace(/:$/, '')] = cells[1];
      }
    }

    // Extract detail bullets
    const detailB = html.match(/id="detailBullets_feature_div"[\s\S]*?<\/ul>/i)?.[0] || '';
    const dbRx = /<span class="a-text-bold">([\s\S]*?)<\/span>\s*<span>([\s\S]*?)<\/span>/gi;
    let dbm;
    while ((dbm = dbRx.exec(detailB)) !== null) {
      const k = decode(dbm[1]).replace(/[\u200E\u200F:]+/g, '').trim();
      const v = decode(dbm[2]).replace(/[\u200E\u200F]+/g, '').trim();
      if (k && v && k.length < 50) specs[k] = v;
    }

    // Extract Important Information sections (Sicherheitshinweise, Inhaltsstoffe/Zutaten, Gebrauchsanweisung)
    const impSection = html.match(/id="important-information"[\s\S]*?(?:id="prodDetails"|id="detailBullets|id="aplus"|id="reviewsMedley")/i)?.[0] || '';
    const importantText = decode(impSection);

    const aplusSection = html.match(/id="aplus"[\s\S]*?(?:id="reviewsMedley"|id="prodDetails")/i)?.[0] || '';
    const aplusText = decode(aplusSection).slice(0, 4000);

    const descSection = html.match(/id="productDescription"[\s\S]*?<\/div>/i)?.[0] || '';
    const descText = decode(descSection);

    const ratingM = html.match(/(\d[.,]\d)\s*von\s*5\s*Sternen/i);
    const rating = ratingM ? ratingM[1].replace('.', ',') : '';
    const countM = html.match(/id="acrCustomerReviewText"[^>]*>([\s\S]*?)<\/span>/i);
    const reviewCount = decode(countM ? countM[1] : '').replace(/[^\d.]/g, '');

    const reviews = [];
    const revRx = /data-hook="review-body"[\s\S]*?<span>([\s\S]*?)<\/span>/gi;
    let rm;
    while ((rm = revRx.exec(html)) !== null && reviews.length < 6) {
      const rt = decode(rm[1]);
      if (rt && rt.length > 15) reviews.push({ author: 'Amazon-Kunde', rating: '', date: '', text: rt.slice(0, 350) });
    }

    return new Response(JSON.stringify({
      ok: true,
      asin,
      amazonUrl: asin ? `https://www.amazon.de/dp/${asin}` : finalUrl,
      name,
      brand,
      manufacturer: specs['Hersteller'] || specs['Marke'] || brand,
      price,
      unitPrice,
      imageUrl,
      rating,
      reviewCount,
      description: [bullets.join('\n'), descText].filter(Boolean).join('\n\n'),
      importantText,
      aplusText,
      allSpecs: specs,
      reviewComments: reviews
    }), { status: 200, headers });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: String(err.message || err) }), { status: 500, headers });
  }
}
