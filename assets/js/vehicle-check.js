/* vehicle-check.js — «Перевірка авто» за номерним знаком або VIN (відкриті дані МВС).
   Безкоштовно — коротка довідка; повний звіт (уся історія реєстрацій, VIN, інші номери, розшук) — з балансу кабінету або карткою.
   VehicleCheck.mount(el, q?) — пошук і результат; VehicleCheck.report(r) — HTML повного звіту; VehicleCheck.mountHistory(el) — у кабінеті. */
const VehicleCheck = (() => {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const date = d => !d ? '—' : /^\d{4}-\d{2}-\d{2}$/.test(String(d)) ? String(d).split('-').reverse().join('.') : new Date(d).toLocaleDateString('uk-UA');
  const FN = () => SUPABASE_URL + '/functions/v1/vehicle-check';
  let price = 69, last = null;
  // пакети звітів: ціна за весь пакет (з service_prices); 5 — вибраний за замовчуванням
  const PACKS = { 1: 69, 5: 245, 10: 390, 50: 1450 };
  let pack = 1;   // за замовчуванням один звіт (69 грн), пакети — нижче як вигідніша опція
  // залишок карткового пакета: токен приходить у листі (?credit=…) або зі сторінки звіту
  const CR_KEY = 'nkCredit';
  const crGet = () => { try{ return JSON.parse(localStorage.getItem(CR_KEY) || 'null'); }catch(e){ return null; } };
  const crSet = v => { try{ v ? localStorage.setItem(CR_KEY, JSON.stringify(v)) : localStorage.removeItem(CR_KEY); }catch(e){} };
  try{
    const u = new URL(location.href), c = u.searchParams.get('credit');
    if (c && /^[a-f0-9]{40}$/.test(c)){ crSet({ t: c }); u.searchParams.delete('credit'); history.replaceState(null, '', u.pathname + (u.search || '') + u.hash); }
  }catch(e){}
  const cap = s => s ? String(s).charAt(0) + String(s).slice(1).toLowerCase() : '';

  // ілюстрація моделі — вільне фото з Вікіпедії (Wikimedia Commons), не фото саме цього авто
  // справжнє фото авто: з оголошення AUTO.RIA (у повному звіті — чітке, у безкоштовній довідці — розмите під замком)
  function realPhoto(r, locked){
    const x = r.ria || {}, src = locked ? (r.ria_teaser && r.ria_teaser.photo) :
      ((x.ad && x.ad.photos && x.ad.photos[0]) || ((x.history || []).find(h => h.photos && h.photos.length) || { photos: [] }).photos[0]);
    if (!src) return '';
    const ad = !locked && (x.ad || (x.history || [])[0]);
    return locked
      ? '<a class="vc-photo vc-real vc-real-locked" data-done="1" href="#vcBuy" onclick="return VehicleCheck.toBuy()"><img src="' + esc(src) + '" alt="" loading="lazy"><span><i class="ti ti-lock"></i>Справжнє фото з оголошення — у повному звіті</span></a>'
      : '<figure class="vc-photo vc-real" data-done="1"><img src="' + esc(src) + '" alt="" loading="lazy"><figcaption>Фото з оголошення AUTO.RIA' + (ad && ad.added ? ' від ' + date(String(ad.added).slice(0, 10)) : '') + '</figcaption></figure>';
  }
  const photoSlot = v => v && v.brand ? '<figure class="vc-photo" data-b="' + esc(v.brand) + '" data-m="' + esc(String(v.model || '').split(/[\s\-]/)[0]) + '" data-mf="' + esc(String(v.model || '').slice(0, 40)) + '" data-y="' + esc(String(v.year || '').slice(0, 4)) + '"></figure>' : '';
  // Роки виробництва з інфобоксу статті Вікіпедії («production = 1995–2002», «2017–present»)
  function prodRange(wikitext){
    // значення може тягнутися кількома рядками ({{ubl | … | …}}) — беремо до наступного параметра інфобоксу
    const re = f => new RegExp('\\|\\s*(' + f + ')\\s*=([\\s\\S]*?)(?=\\n\\s*\\|\\s*[a-z_а-яіїє ]+\\s*=|\\n\\}\\})', 'i');
    const m = re('production|виробництво|роки виробництва').exec(wikitext || '') || re('model_years|model years').exec(wikitext || '');
    if (!m) return null;
    const t = m[2].replace(/<ref[\s\S]*?(<\/ref>|\/>)/gi, '').replace(/\{\{[^{}]*\}\}/g, x => x.replace(/[^0-9\s–\-a-zA-Zа-яіїє]/gi, ' '));
    const ys = (t.match(/\b(19[3-9]\d|20[0-4]\d)\b/g) || []).map(Number);
    if (!ys.length) return null;
    const open = /present|теперішн|донині|по т\.\s*ч|наш час/i.test(t) || /[–\-]\s*$/.test(t.trim());
    return [Math.min(...ys), open ? new Date().getFullYear() : Math.max(...ys)];
  }
  /* Пробіг і фото від власника: схвалені записи з калькулятора brokservisavto.com (RPC owner_mileage_public, функція owner-photos).
     Лише на сайті: в iOS-застосунку не запитуємо й не показуємо (App Store: без контенту користувачів).
     На вердикт і ознаку скручування не впливає, бо це неперевірені дані. */
  function ownerMount(r){
    if (isIOS()) return '';
    const plates = r.plates || [], id = r.by === 'plate' ? r.q : plates.length === 1 ? plates[0] : '';   // старий номер авто міг перейти на інше
    const ids = [r.vin, id].filter(Boolean);
    return ids.length ? '<div class="vc-own" data-ids="' + esc(ids.join(',')) + '"></div><div class="vc-ownph"></div>' : '';
  }
  async function loadOwnerPhotos(root){
    if (isIOS()) return;
    const el = (root || document).querySelector('.vc-ownph:not([data-done])'), r = pdfData; if (!el || !r) return;
    el.dataset.done = '1';
    try{
      const t = /^[a-f0-9]{40}$/.test(String(r.token)) ? r.token : new URLSearchParams(location.search).get('t') || undefined;
      const h = { 'Content-Type': 'application/json', apikey: SUPABASE_ANON };
      if (!t){ const s = await currentSession(); if (!s) return; h.Authorization = 'Bearer ' + s.access_token; }
      const res = await fetch(SUPABASE_URL + '/functions/v1/owner-photos', { method: 'POST', headers: h, body: JSON.stringify({ q: r.q, token: t }) });
      if (!res.ok) return;
      const items = (await res.json()).items || []; if (!items.length) return;
      r.owner_photos = items;
      el.innerHTML = '<h3 style="font-size:16px;margin:1.25rem 0 .5rem">Фото від власника</h3>' + items.map(x =>
        '<div class="text-xs text-muted" style="margin-top:.5rem">Надіслано ' + date(x.date) + '</div><div class="cp-grid">' + x.photos.map((u, i) =>
          '<a href="' + esc(u) + '" target="_blank" rel="noopener"><img src="' + esc(u) + '" alt="Фото від власника ' + (i + 1) + '" loading="lazy"></a>').join('') + '</div>').join('');
    }catch(e){ console.error('Фото власника:', e); }
  }
  // фото для PDF: вписуємо в рамку 4:3 і вшиваємо в сторінку; одне невдале фото не зриває весь PDF
  async function pdfPhotos(r){
    const all = (r.owner_photos || []).flatMap(x => x.photos.map(u => ({ u, d: x.date }))).slice(0, 6), out = [];
    for (const p of all){
      try{
        const res = await fetch(p.u); if (!res.ok) throw new Error(res.status);
        const src = URL.createObjectURL(await res.blob()), im = new Image();
        await new Promise((ok, no) => { im.onload = ok; im.onerror = no; im.src = src; });
        const c = document.createElement('canvas'); c.width = 720; c.height = 540;
        const g = c.getContext('2d'), k = Math.min(720 / im.naturalWidth, 540 / im.naturalHeight), w = im.naturalWidth * k, h = im.naturalHeight * k;
        g.fillStyle = '#f3f4f6'; g.fillRect(0, 0, 720, 540); g.drawImage(im, (720 - w) / 2, (540 - h) / 2, w, h);
        URL.revokeObjectURL(src); out.push({ src: c.toDataURL('image/jpeg', 0.85), d: p.d });
      }catch(e){ console.error('Фото для PDF:', e); }
    }
    let h = '';
    for (let i = 0; i < out.length; i += 2) h += '<div data-nosplit>' + (i ? '' : '<div style="font-size:15px;font-weight:700;padding:16px 0 6px">Фото від власника, ' + [...new Set(out.map(x => date(x.d)))].join(', ') + '</div>') +
      '<div style="display:flex;gap:16px;padding-bottom:12px">' + out.slice(i, i + 2).map(x => '<img src="' + x.src + '" style="width:360px;height:270px;display:block">').join('') + '</div></div>';
    return h;
  }
  async function loadOwner(root){
    if (isIOS()) return;
    const el = (root || document).querySelector('.vc-own:not([data-done])'), r = pdfData; if (!el || !r) return;
    el.dataset.done = '1';
    try{
      const res = await fetch(SUPABASE_URL + '/rest/v1/rpc/owner_mileage_public', { method: 'POST',
        headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON, Authorization: 'Bearer ' + SUPABASE_ANON }, body: JSON.stringify({ p_ids: el.dataset.ids.split(',') }) });
      if (!res.ok) return;
      const y = Number(r.vehicle && r.vehicle.year) || 0, ads = (r.mileage && r.mileage.points) || [];
      const list = (await res.json()).filter(x => !y || !x.year || x.year === y);   // інший рік — номер належав іншому авто
      if (!list.length) return;
      r.owner_mileage = list.map(x => {
        const more = ads.filter(p => p.date <= x.mileage_on && p.km * 1000 > x.mileage_km + 3000).sort((a, b) => b.km - a.km)[0];
        return { date: x.mileage_on, km: x.mileage_km, more: more ? 'менше, ніж в оголошенні від ' + date(more.date) + ': ' + more.km + ' тис. км' : '' };
      });
      el.innerHTML = '<h3 style="font-size:16px;margin:1.25rem 0 .5rem">Пробіг зі слів власника</h3><div class="vc-hist">' + r.owner_mileage.map(x =>
        '<div class="vc-ev"><div class="vc-dt">' + date(x.date) + '</div><div><b>' + Number(x.km).toLocaleString('uk-UA') + ' км</b>' +
        (x.more ? '<div class="text-xs" style="color:#b91c1c">' + esc(x.more) + '</div>' : '') + '</div></div>').join('') + '</div>' +
        '<p class="text-xs text-muted" style="margin:.4rem 0 0">Дані надіслав власник або людина з його дозволом. Показання одометра ми не перевіряли.</p>';
    }catch(e){ console.error('Пробіг власника:', e); }
  }
  function loadPhotos(root){
    loadOwner(root); loadOwnerPhotos(root);
    (root || document).querySelectorAll('.vc-photo:not([data-done])').forEach(async f => {
      f.dataset.done = '1';
      const b = f.dataset.b || '', m = f.dataset.m || '', mf = f.dataset.mf || m, y = Number(f.dataset.y) || 0;
      const cyr = /[А-ЯІЇЄ]/i.test(b), host = cyr ? 'uk' : 'en';
      const brandWord = b.split(/[\s\-]/)[0].toLowerCase();
      // ключ моделі в назві статті: «E 280» у Mercedes → «e-class», інакше перше слово моделі
      let mk = m.toLowerCase();
      if (/^mercedes/i.test(b) && /^[a-z]{1,3}$/i.test(m)) mk = m.toLowerCase() + '-class';
      const key = 'vcPh2:' + b + '|' + mf + '|' + y;
      try{ const c = sessionStorage.getItem(key); if (c){ show(f, JSON.parse(c)); return; } }catch(e){}
      try{
        const q = encodeURIComponent((b.charAt(0) + b.slice(1).toLowerCase()) + (mf ? ' ' + mf : '') + (y ? ' ' + y : ''));
        const res = await fetch('https://' + host + '.wikipedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrnamespace=0&gsrlimit=10&gsrsearch=' + q +
          '&prop=pageimages|info|revisions&rvprop=content&rvslots=main&rvsection=0&inprop=url&piprop=thumbnail&pithumbsize=640&pilicense=free');
        const d = await res.json();
        const pages = Object.values((d.query && d.query.pages) || {}).sort((x, z) => x.index - z.index);
        const nowY = new Date().getFullYear();
        let best = null, gens = 0;
        for (const pg of pages){
          const tl = pg.title.toLowerCase();
          if (!pg.thumbnail || !tl.includes(brandWord) || /engine|двигун|list of|список/i.test(tl)) continue;
          if (mk && !tl.includes(mk) && !tl.includes(mk.replace(/-/g, ' '))) continue;
          const rv = pg.revisions && pg.revisions[0];
          const wt = rv ? ((rv.slots && rv.slots.main && (rv.slots.main['*'] || rv.slots.main.content)) || rv['*'] || '') : '';
          const r = prodRange(wt);
          if (/\(|mk\s?\d|generation|покоління/i.test(tl)) gens++;
          if (!y){ if (!best) best = { pg, span: 99 }; continue; }
          if (!r || y < r[0] - 1 || y > r[1] + 1) continue;
          const span = r[1] - r[0];
          if (!best || span < best.span) best = { pg, span };
        }
        // загальна стаття про модель за 15+ років показує найновіше покоління: якщо у моделі є окремі статті про покоління,
        // а потрібного серед них не знайшли, — для старого авто краще без фото, ніж із чужим поколінням
        if (best && y && best.span > 15 && y < nowY - 6 && gens > 0) best = null;
        const val = best ? { src: best.pg.thumbnail.source, url: best.pg.fullurl, title: best.pg.title } : null;
        try{ sessionStorage.setItem(key, JSON.stringify(val)); }catch(e){}
        show(f, val);
      }catch(e){ f.remove(); }
    });
    function show(f, v){
      if (!v){ f.remove(); return; }
      f.innerHTML = '<img src="' + esc(v.src) + '" alt="' + esc(v.title) + '" loading="lazy" referrerpolicy="no-referrer"><figcaption>Ілюстрація моделі, не фото цього авто · <a href="' + esc(v.url) + '" target="_blank" rel="noopener nofollow">Вікіпедія</a></figcaption>';
    }
  }

  async function loadPrice(){
    try{
      const sb = await sbReady();
      const { data } = await sb.from('service_prices').select('code, price, active').in('code', ['vehicle_check', 'vehicle_pack5', 'vehicle_pack10', 'vehicle_pack50']);
      (data || []).forEach(x => { const n = x.code === 'vehicle_check' ? 1 : Number(x.code.replace('vehicle_pack', '')); if (x.active) PACKS[n] = Number(x.price); else if (n > 1) delete PACKS[n]; });
      price = PACKS[1]; if (!PACKS[pack]) pack = 1;
    }catch(e){}
    return price;
  }
  async function call(body, auth){
    const h = { 'Content-Type': 'application/json', apikey: SUPABASE_ANON };
    if (auth){ const s = await currentSession(); if (s) h.Authorization = 'Bearer ' + s.access_token; }
    const res = await fetch(FN(), { method: 'POST', headers: h, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(d.error || 'error'), { status: res.status });
    return d;
  }

  function vline(v){
    return [v.brand, v.model].filter(Boolean).map(esc).join(' ') + (v.year ? ', ' + esc(v.year) + ' р.' : '');
  }
  function specs(v, r){
    const pr = r ? plateRegion(r) : null, lc = licCat(v);
    const rows = [['Регіон номера', pr ? r.q.slice(0, 2) + ' · ' + pr : ''], ['Категорія прав', lc || ''], ['Колір', cap(v.color)], ['Пальне', cap(v.fuel)], ['Обʼєм двигуна', v.capacity ? v.capacity + ' см³' : ''], ['Тип', cap(v.kind)],
      ['Кузов', cap(v.body)], ['Призначення', cap(v.purpose)], ['Власна / повна маса', v.own_weight ? v.own_weight + ' / ' + (v.total_weight || '—') + ' кг' : '']].filter(r => r[1]);
    return '<div class="vc-specs">' + rows.map(r => '<div><span>' + r[0] + '</span><b>' + esc(r[1]) + '</b></div>').join('') + '</div>';
  }

  const W_KEYS = { brandmodel: 'Марка й модель', color: 'Колір', vehiclenumber: 'Номер', bodynumber: 'Номер кузова / VIN', chassisnumber: 'Номер шасі', enginenumber: 'Номер двигуна',
    illegalseizuredate: 'Дата незаконного заволодіння', organunit: 'Орган поліції', insertdate: 'Внесено в базу', cartype: 'Тип' };
  const wItem = x => '<div class="text-xs" style="margin-top:6px;line-height:1.6">' + Object.entries(x).filter(([k, v]) => v && W_KEYS[k]).map(([k, v]) =>
    W_KEYS[k] + ': <b>' + esc(/date$/.test(k) ? date(String(v).slice(0, 10)) : v) + '</b>').join(' · ') + '</div>';
  const wAlert = w => '<div class="msg show msg-err" style="margin:0 0 1rem"><b>Авто є в базі розшуку МВС</b> — не купуйте й не оформлюйте його без перевірки в сервісному центрі МВС' + (w.items || []).map(wItem).join('') + '</div>';
  // плитки: відкрита й під замком (розмитий приклад — не справжні дані)
  const tile = (l, v, ic) => '<div class="vc-tile"><span>' + (ic ? '<i class="ti ti-' + ic + '"></i>' : '') + l + '</span><b>' + esc(v) + '</b></div>';
  const lockTile = (l, fake, ic) => '<a class="vc-tile vc-locked" href="#vcBuy" onclick="return VehicleCheck.toBuy()"><span>' + (ic ? '<i class="ti ti-' + ic + '"></i>' : '') + l + '</span><b><em>' + fake + '</em><i class="ti ti-lock"></i></b></a>';
  const ORIGIN = { import: ['Ввезено з-за кордону', 'world'], new: ['Новим · перша реєстрація в Україні', 'sparkles'], dealer: ['Куплено в автосалоні', 'building-store'] };
  function vinBlock(r, full){
    const i = r.vin_info; if (!i && !r.vin_masked && !r.vin) return '';
    const rows = [];
    if (i){
      if (i.country) rows.push(tile('Країна виробництва', [i.country, i.plant_city ? title(i.plant_city) : ''].filter(Boolean).join(', '), 'world'));
      if (i.maker) rows.push(tile('Виробник', title(i.maker), 'building-factory'));
      if (i.model_year) rows.push(tile('Модельний рік', i.model_year, 'calendar'));
      if (full){
        if (i.market) rows.push(tile('Авто для ринку', i.market, 'map-pin'));
        if (i.model) rows.push(tile('Модель (за VIN)', [i.make, i.model, i.series && i.series.length < 20 ? i.series : '', i.trim].filter(Boolean).join(' '), 'car'));
        if (i.engine) rows.push(tile('Двигун', i.engine + (i.power_hp ? ', ' + i.power_hp + ' к.с.' : ''), 'engine'));
        if (i.drive) rows.push(tile('Привід', i.drive, 'steering-wheel'));
        if (i.transmission) rows.push(tile('Коробка передач', i.transmission, 'manual-gearbox'));
        if (i.body) rows.push(tile('Кузов (за VIN)', i.body, 'car-suv'));
        if (i.plant) rows.push(tile('Завод', i.plant, 'building-factory-2'));
      } else if (i.market_known) rows.push(lockTile('Авто для ринку', 'Північна Америка', 'map-pin'));
    }
    const vin = full && r.vin ? tile('VIN', r.vin, 'barcode') : r.vin_masked ? '<a class="vc-tile vc-locked" href="#vcBuy" onclick="return VehicleCheck.toBuy()"><span><i class="ti ti-barcode"></i>VIN</span><b>' + esc(r.vin_masked) + '<i class="ti ti-lock"></i></b></a>' : '';
    return '<h4 class="vc-h">Розшифрування VIN</h4><div class="vc-tiles">' + vin + rows.join('') + '</div>' + usBlock(r, full);
  }
  // Авто з ринку США/Канади: такі часто ввозять з аукціонів Copart / IAAI. У довідці — позначка, у повному звіті —
  // швидкі посилання на офіційний пошук аукціонів і пошук архівів за повним VIN (дані аукціонів ми не копіюємо).
  function usBlock(r, full){
    const i = r.vin_info || {};
    const us = full ? /Америк/.test(i.market || '') : i.market_known;
    if (!us) return '';
    if (!full || !r.vin) return '<a class="vc-us" href="#vcBuy" onclick="return VehicleCheck.toBuy()"><i class="ti ti-flag"></i><span><b>Авто зі США або Канади</b>' +
      'Такі авто часто купують на страхових аукціонах Copart та IAAI після ДТП чи затоплення. У повному звіті — повний VIN і швидкі посилання на історію аукціонів.</span></a>';
    const v = encodeURIComponent(r.vin);
    const a = (href, icon, label) => '<a class="btn btn-ghost btn-sm" href="' + href + '" target="_blank" rel="noopener nofollow" onclick="VehicleCheck.copyVin(\'' + esc(r.vin) + '\')"><i class="ti ti-' + icon + '"></i>' + label + '</a>';
    return '<div class="vc-us vc-us-full"><i class="ti ti-flag"></i><span><b>Авто зі США або Канади — перевірте аукціонну історію</b>' +
      'Перевірте, чи не продавалося авто на аукціонах після ДТП, затоплення чи як «total loss»: фото пошкоджень, ціна продажу, пробіг. VIN скопіюється автоматично.' +
      '<span class="row" style="gap:6px;flex-wrap:wrap;margin-top:.6rem">' +
      a('https://www.copart.com/lotSearchResults?free=true&query=' + v, 'gavel', 'Copart') +
      a('https://www.iaai.com/Search?Keyword=' + v, 'gavel', 'IAAI') +
      a('https://www.google.com/search?q=%22' + v + '%22+copart+OR+iaai', 'search', 'Архіви аукціонів') +
      '</span><small>Copart та IAAI показують лише поточні лоти; продані раніше авто шукайте в архівах.</small></span></div>';
  }
  function copyVin(v){ try{ navigator.clipboard && navigator.clipboard.writeText(v); }catch(e){} }
  // оголошення про продаж на AUTO.RIA: фото, пробіг, ціна (лише в повному звіті)
  function riaBlock(r){
    const x = r.ria; if (!x) return '';
    if (!x.found && !(x.history || []).length) return '<p class="text-xs text-muted" style="margin:1rem 0 0">На AUTO.RIA оголошень про продаж цього авто не знайдено.</p>';
    // попередні оголошення з нашого архіву (оголошення, які ми бачили раніше, навіть якщо їх уже зняли)
    const hist = (x.history || []).map(h => '<a class="vc-adh" href="' + esc(h.url || '#') + '" target="_blank" rel="noopener">' +
      (h.photos && h.photos[0] ? '<img src="' + esc(h.photos[0]) + '" loading="lazy" alt="">' : '<span class="vc-adh-ph"><i class="ti ti-photo-off"></i></span>') +
      '<span><b>' + (h.usd ? '$' + Number(h.usd).toLocaleString('uk-UA') : 'Ціна —') + '</b>' + (h.mileage_k != null ? ' · ' + h.mileage_k + ' тис. км' : '') +
      '<br><small>' + (h.added ? 'від ' + date(String(h.added).slice(0, 10)) : '') + (h.city ? ' · ' + esc(h.city) : '') + (h.sold ? ' · продано' : '') + '</small></span></a>').join('');
    const histHtml = hist ? '<h4 class="vc-h">Попередні оголошення</h4><div class="vc-adhs">' + hist + '</div>' : '';
    const a = x.ad, p = x.params || {}, t = [];
    if (a){
      if (a.mileage_k != null) t.push(tile('Пробіг в оголошенні', a.mileage_k + ' тис. км', 'gauge'));
      if (a.usd) t.push(tile(a.sold ? 'Продано за' : 'Ціна в оголошенні', '$' + Number(a.usd).toLocaleString('uk-UA'), 'currency-dollar'));
      if (a.added) t.push(tile('Оголошення від', date(String(a.added).slice(0, 10)), 'calendar'));
      if (a.city) t.push(tile('Місто', a.city, 'map-pin'));
      if (a.sold) t.push(tile('Статус', 'Продано ' + date(String(a.sold).slice(0, 10)), 'check'));
    } else {
      // архів оголошень за рік (пошук за VIN / номером): «Пробіг від 97 до 97 тис.км» → «97 тис. км»
      const mm = String(p.mileage || '').match(/від\s*(\d+)\s*до\s*(\d+)/);
      if (p.mileage) t.push(tile('Пробіг у попередньому оголошенні', mm ? (mm[1] === mm[2] ? mm[1] : mm[1] + '–' + mm[2]) + ' тис. км' : p.mileage.replace(/^Пробіг /, ''), 'gauge'));
      if (p.region) t.push(tile('Продавали в області', p.region, 'map-pin'));
      if (p.color) t.push(tile('Колір в оголошенні', p.color, 'palette'));
      if (p.drive) t.push(tile('Привід', p.drive, 'steering-wheel'));
    }
    if (p.modification) t.push(tile('Модифікація', p.modification, 'engine'));
    if (p.generation) t.push(tile('Покоління', p.generation, 'versions'));
    const ph = a && a.photos && a.photos.length ? '<div class="vc-gal">' + a.photos.map(u => '<a href="' + esc(u) + '" target="_blank" rel="noopener"><img src="' + esc(u) + '" loading="lazy" alt=""></a>').join('') + '</div>' : '';
    return '<h4 class="vc-h">' + (a ? 'Оголошення на AUTO.RIA' : 'Авто продавали на AUTO.RIA') + '</h4>' + ph + '<div class="vc-tiles">' + t.join('') + '</div>' +
      (a && a.url ? '<a class="btn btn-ghost btn-sm" style="margin-top:.6rem" href="' + esc(a.url) + '" target="_blank" rel="noopener"><i class="ti ti-external-link"></i>Відкрити оголошення</a>' : '') +
      histHtml +
      '<p class="text-xs text-muted" style="margin:.5rem 0 0">' + (a ? 'Дані й фото — з оголошення про продаж на AUTO.RIA.' : 'Дані з оголошення про продаж цього авто на AUTO.RIA за останній рік (саме оголошення вже зняте).') + ' Порівняйте пробіг із тим, що каже продавець.</p>';
  }
  function title(s){ return String(s || '').toLowerCase().replace(/(^|[\s\-,(])(\S)/g, (m, a, b) => a + b.toUpperCase()); }


  // регіон за першими літерами номера (серії 2004+ і 2013+)
  const PREG = { 'АА':'м. Київ','КА':'м. Київ','АІ':'Київська обл.','КІ':'Київська обл.','АВ':'Вінницька обл.','КВ':'Вінницька обл.',
    'АС':'Волинська обл.','КС':'Волинська обл.','АЕ':'Дніпропетровська обл.','КЕ':'Дніпропетровська обл.','АН':'Донецька обл.','КН':'Донецька обл.','АМ':'Житомирська обл.','КМ':'Житомирська обл.',
    'АО':'Закарпатська обл.','КО':'Закарпатська обл.','АР':'Запорізька обл.','КР':'Запорізька обл.','АТ':'Івано-Франківська обл.','КТ':'Івано-Франківська обл.','ВА':'Кіровоградська обл.','НА':'Кіровоградська обл.',
    'ВВ':'Луганська обл.','НВ':'Луганська обл.','ВС':'Львівська обл.','НС':'Львівська обл.','ВЕ':'Миколаївська обл.','НЕ':'Миколаївська обл.','ВН':'Одеська обл.','НН':'Одеська обл.',
    'ВІ':'Полтавська обл.','НІ':'Полтавська обл.','ВК':'Рівненська обл.','НК':'Рівненська обл.','ВМ':'Сумська обл.','НМ':'Сумська обл.','ВО':'Тернопільська обл.','НО':'Тернопільська обл.',
    'АХ':'Харківська обл.','КХ':'Харківська обл.','ВТ':'Херсонська обл.','НТ':'Херсонська обл.','ВХ':'Хмельницька обл.','НХ':'Хмельницька обл.','СА':'Черкаська обл.','ІА':'Черкаська обл.',
    'СВ':'Чернігівська обл.','ІВ':'Чернігівська обл.','СЕ':'Чернівецька обл.','ІЕ':'Чернівецька обл.','АК':'АР Крим','КК':'АР Крим','СН':'м. Севастополь','ІН':'м. Севастополь' };
  const plateRegion = r => r.by === 'plate' && /^[А-ЯІЇЄ]{2}\d{4}/.test(r.q) ? PREG[r.q.slice(0, 2)] || null : null;
  // категорія посвідчення водія — орієнтовно, за типом і повною масою
  function licCat(v){
    const k = String(v.kind || '').toUpperCase(), m = Number(v.total_weight) || 0;
    if (/МОТО|МОПЕД|СКУТЕР/.test(k)) return 'A';
    if (/АВТОБУС/.test(k)) return 'D';
    if (/ПРИЧІП/.test(k)) return m && m <= 750 ? 'B' : m && m <= 3500 ? 'BE' : 'CE';
    if (/ЛЕГКОВ/.test(k)) return 'B';
    if (/ВАНТАЖ|СПЕЦ/.test(k)) return m && m <= 3500 ? 'B' : 'C';
    return null;
  }
  const usd = n => '$' + Number(n).toLocaleString('uk-UA');
  function priceBadge(r){
    const p = r.market_price; if (!p || !p.usd) return '';
    return '<div class="vc-price"><b>≈ ' + usd(p.usd) + '</b><span><b class="vc-price-l">Ринкова ціна</b>' + (p.low && p.high ? 'зазвичай ' + usd(p.low) + ' – ' + usd(p.high) + '<br>' : '') +
      'за ' + p.n + ' ' + plural(p.n, 'оголошенням', 'оголошеннями', 'оголошеннями') + ' AUTO.RIA</span></div>';
  }
  // «Було на продажу»: розмиті фото з кількістю й список закритих полів
  function adTeaser(r){
    const t = r.ria_teaser; if (!t) return '';
    const ph = (t.photos && t.photos.length ? t.photos : t.photo ? [t.photo] : []);
    const gal = ph.length > 1 ? '<a class="vc-tgal" href="#vcBuy" onclick="return VehicleCheck.toBuy()">' + ph.map(u => '<span><img src="' + esc(u) + '" alt="" loading="lazy"><i class="ti ti-lock"></i></span>').join('') +
      (t.photo_count ? '<em>' + t.photo_count + ' фото</em>' : '') + '</a>' : '';
    const h = t.has || {}, f = [];
    if (h.usd) f.push(lockTile(h.sold ? 'Продано за' : 'Ціна', '$14 900', 'currency-dollar'));
    if (h.mileage) f.push(lockTile('Пробіг', '186 тис. км', 'gauge'));
    if (h.date) f.push(lockTile('Дата оголошення', '12.03.2025', 'calendar'));
    if (h.gearbox) f.push(lockTile('Коробка', 'Автомат', 'manual-gearbox'));
    if (h.fuel) f.push(lockTile('Двигун', 'Бензин, 3.0 л', 'engine'));
    if (h.city) f.push(lockTile('Місто', 'Миколаїв', 'map-pin'));
    return '<h4 class="vc-h">Було на продажу' + (t.ads > 1 ? ' · ' + t.ads + ' оголошення' : '') + '</h4>' + gal + '<div class="vc-tiles">' + f.join('') + '</div>';
  }

  // Не знайдено в реєстраційних даних: картки «Держреєстрація», «Розшук», «Розшифрування VIN» + стеження
  function notFound(r){
    const vin = r.by === 'vin';
    const sec = (t, body) => '<div class="card vc-nf"><div class="vc-nf-h"><b>' + t + '</b><span>Україна</span></div>' + body + '</div>';
    const reg = sec('Держреєстрація', '<p class="vc-nf-v">За ' + (vin ? 'цим VIN' : 'цим номером') + ' записів у реєстрі МВС не знайдено</p>' +
      '<p class="text-xs text-muted" style="margin:.5rem 0 0">Відкриті дані МВС зараз охоплюють операції до кінця серпня 2026 р. З 1 липня 2026 р. МВС не публікує номерні знаки, тому авто, вперше зареєстровані після цього, ' +
      (vin ? 'зʼявляться за VIN після наступної публікації МВС.' : 'за номером не знаходяться — перевірте за VIN (він є в техпаспорті й під лобовим склом).') +
      (vin ? '' : ' Також звірте номер: у старих форматах і транзитних номерах бувають розбіжності.') + '</p>');
    const w = r.wanted == null ? '<p class="vc-nf-v text-muted">Не вдалося перевірити зараз — спробуйте пізніше</p>'
      : '<p class="vc-nf-v" style="color:var(--green)">Транспортний засіб не перебуває в розшуку</p>';
    const dv = vin ? r.q : r.ad_vin;
    const dec = dv ? '<div class="card vc-nf" id="vcVinDec"><div class="vc-nf-h"><b>Розшифрування VIN</b></div><p class="text-sm text-muted" style="margin:0">Розшифровуємо…</p></div>' : '';
    if (dv) setTimeout(() => vinDecodeInto(dv, vin ? '' : r.ad_source || 'auto.ria'), 0);
    else if (!vin && !r._looked) setTimeout(() => riaLookup(r.q), 0);   // шукаємо оголошення з цим номером на AUTO.RIA
    // номер без VIN: просимо ввести VIN (є в техпаспорті й під лобовим склом) — запамʼятовуємо пару й шукаємо за VIN
    const ask = !vin && !dv ? '<div class="card vc-nf"><div class="vc-nf-h"><b>Знаєте VIN цього авто?</b><span>Перевіримо історію за VIN</span></div>' +
      '<div class="row" style="gap:8px;flex-wrap:wrap;justify-content:center"><input id="vcLinkVin" class="input" maxlength="17" placeholder="17 символів, напр. WVWZZZ1KZ6W312345" style="flex:1 1 220px;text-transform:uppercase">' +
      '<button type="button" class="btn btn-primary" onclick="VehicleCheck.linkVin(\'' + esc(r.q) + '\')">Перевірити</button></div>' +
      '<div class="msg" id="vcLinkMsg" style="margin-top:.5rem"></div><p class="text-xs text-muted" style="margin:.5rem 0 0">VIN є у свідоцтві про реєстрацію, під лобовим склом і в оголошенні про продаж. Пару «номер — VIN» запамʼятаємо, щоб наступного разу авто знаходилось за номером.</p></div>' : '';
    return reg + sec('Розшук', w) + dec + ask + expertBox(dv || r.q, 'notfound', !dv) + cvBox(dv || r.q, 'notfound', dv ? !isUaVin(dv) : true) + watchBox(dv || r.q, 'notfound');
  }
  // номер є в оголошенні на AUTO.RIA → VIN з оголошення; знайшли — показуємо результат заново (сервер уже бачить пару в архіві)
  async function riaLookup(plate){
    const box = document.getElementById('vcLinkMsg');
    try{
      const res = await fetch(SUPABASE_URL + '/functions/v1/ria-harvest?a=lookup', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON }, body: JSON.stringify({ q: plate }) });
      const d = await res.json().catch(() => ({}));
      if (d.vin){
        if (box){ box.className = 'msg show msg-ok'; box.textContent = 'Знайшли оголошення з цим номером на AUTO.RIA — VIN ' + d.vin + '. Оновлюємо результат…'; }
        setTimeout(() => { location.href = '/perevirka-avto?q=' + encodeURIComponent(plate); }, 600);
      }
    }catch(e){}
  }
  async function linkVin(plate){
    const i = document.getElementById('vcLinkVin'), m = document.getElementById('vcLinkMsg');
    const v = String(i && i.value || '').toUpperCase().replace(/[\s-]/g, '');
    const err = t => { if (m){ m.className = 'msg show msg-err'; m.textContent = t; } };
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(v)) return err('VIN має 17 символів: латинські літери (крім I, O, Q) і цифри.');
    try{ await call({ action: 'link', q: plate, vin: v, source: 'notfound' }); }catch(e){ if (e.status === 429) return err('Забагато запитів. Спробуйте пізніше.'); }
    location.href = '/perevirka-avto?q=' + encodeURIComponent(v);
  }
  async function vinDecodeInto(v, fromAd){
    const el = document.getElementById('vcVinDec'); if (!el) return;
    try{
      if (typeof VinTools === 'undefined') await loadScript('/assets/js/vin.js');
      const d = await VinTools.decode(v);
      const FUEL = { petrol: 'Бензин', diesel: 'Дизель', electric: 'Електро', hybrid: 'Гібрид' };
      const rows = [['Марка', d.make], ['Модель', d.model], ['Рік', d.year], ['Виготовлено', d.country], ['Двигун', [FUEL[d.fuel], d.cc ? (d.cc / 1000).toFixed(1) + ' л' : ''].filter(Boolean).join(', ')], ['Кузов', d.body], ['VIN', d.vin]].filter(x => x[1]);
      el.innerHTML = '<div class="vc-nf-h"><b>Розшифрування VIN</b>' + (fromAd ? '<span>' + (fromAd === 'users' ? 'VIN за даними користувачів' : fromAd === 'owner' ? 'VIN додано власником звіту' : 'VIN за оголошенням про продаж на AUTO.RIA') + '</span>' : '') + '</div><div class="vc-specs">' + rows.map(x => '<div><span>' + x[0] + '</span><b>' + esc(x[1]) + '</b></div>').join('') + '</div>' +
        (d.checkOk === false ? '<p class="text-xs" style="color:var(--red);margin:.5rem 0 0">Контрольна цифра VIN не сходиться — перевірте, чи правильно введено VIN.</p>' : '') +
        '<a class="btn btn-ghost btn-sm" style="margin-top:.75rem" href="/rozshyfrovka-vin?vin=' + encodeURIComponent(d.vin) + '">Детальніше</a>';
    }catch(e){ el.remove(); }
  }
  // carVertical (партнерська програма, договір № 1.1.1-524/26): історія авто за кордоном для пригнаних авто.
  // Посилання з VIN/номером у sub3 (сторінка UA precheck), sub2 — місце на сайті. Промокод FORWARDCARUA — −20%.
  const CV_URL = 'https://www.carvertical.deal/4LDSHKX/9GG2SS/?uid=179&source_id=AFF&sub1=forwardcarua';
  const isUaVin = v => /^Y[6-9]/.test(String(v || ''));
  function cvBox(key, src, show){
    if (isIOS()) return '';   // iOS-застосунок: без зовнішніх покупок (правила App Store)
    if (!key || !show) return '';
    const href = CV_URL + '&sub2=' + encodeURIComponent(src || 'site') + '&sub3=' + encodeURIComponent(key);
    return '<div class="card cv-box no-print">' +
      '<div class="cv-head"><img src="/assets/img/partners/carvertical-white.png" alt="carVertical" width="150" height="22" loading="lazy"><span class="cv-tag">Партнер</span></div>' +
      '<b class="cv-title">Перевірте історію авто за кордоном</b>' +
      '<p class="text-sm text-muted" style="margin:.35rem 0 .75rem">Наші дані охоплюють реєстрацію в Україні. Пробіг, ДТП, пошкодження та аукціони в США і Європі покаже звіт carVertical.</p>' +
      '<div class="cv-row"><a class="btn cv-btn" href="' + href + '" target="_blank" rel="sponsored noopener" onclick="VehicleCheck.cvClick(\'' + esc(src) + '\')">Перевірити на carVertical <i class="ti ti-external-link"></i></a>' +
      '<span class="cv-code">Промокод <b>FORWARDCARUA</b> — знижка 20%</span></div>' +
      '<p class="cv-note">Партнерське посилання. Послугу надає та продає carVertical (UAB cV Group). Усі права на звіт належать carVertical.</p></div>';
  }
  function cvClick(src){ try{ if (typeof gtag === 'function') gtag('event', 'carvertical_click', { source: src }); }catch(e){} try{ track('carvertical_click', { source: src }); }catch(e){} }
  // ── детальна перевірка за VIN (вручну, за реєстрами) — 500 грн, довідка приходить на email ──
  let EXPERT_PRICE = 500;
  const EXPERT_SECTIONS = [['restrictions', 'Обмеження'], ['drorm', 'ДРОРМ'], ['fines', 'Штрафи'], ['enforcement', 'Виконавчі провадження'], ['encumbrances', 'Обтяження'], ['conclusion', 'Висновок']];
  function expertBox(q, src, needVin, inline){
    if (isIOS()) return '';
    if (!q) return '';
    const id = 'vx' + Math.random().toString(36).slice(2, 7);
    return '<div class="' + (inline ? 'vc-expert vc-expert-in' : 'card vc-expert') + ' no-print" id="' + id + '" data-q="' + esc(q) + '" data-src="' + esc(src || '') + '">' +
      (inline ? '<ul class="text-sm" style="margin:0 0 .9rem;padding-left:18px;line-height:1.7"><li><b>Усе з повного звіту МВС</b> — посилання прийде на email одразу після оплати</li><li>Обмеження на реєстраційні дії</li><li>ДРОРМ: застава, обтяження</li><li>Штрафи й виконавчі провадження</li><li>Довідка з висновком експерта (PDF), без персональних даних</li></ul>' :
      '<div class="vc-expert-head"><i class="ti ti-file-search"></i><div><b>Детальна перевірка за реєстрами</b>' +
      '<div class="text-sm text-muted">Обмеження, ДРОРМ, штрафи, виконавчі провадження та обтяження — за VIN</div></div></div>') +
      '<button class="btn btn-block vc-expert-btn" onclick="VehicleCheck.expertOpen(\'' + id + '\')"><i class="ti ti-shield-check"></i>Замовити детальну перевірку · ' + EXPERT_PRICE + ' грн</button>' +
      '<div class="vc-expert-form" style="display:none">' +
        (needVin ? '<div class="field"><label class="label">VIN авто</label><input class="input" data-f="vin" maxlength="17" placeholder="17 символів" style="text-transform:uppercase"></div>' : '') +
        '<div class="field"><label class="label">Email — сюди прийде довідка</label><input class="input" data-f="email" type="email" autocomplete="email" placeholder="you@example.com"></div>' +
        '<div class="field"><label class="label">Телефон (необовʼязково)</label><input class="input" data-f="phone" type="tel" autocomplete="tel" placeholder="+380"></div>' +
        '<div class="msg" data-f="msg"></div>' +
        '<button class="btn btn-block vc-expert-pay" onclick="VehicleCheck.expertPay(\'' + id + '\')"><i class="ti ti-credit-card"></i>Оплатити ' + EXPERT_PRICE + ' грн</button>' +
        '<p class="text-xs text-muted" style="margin:.5rem 0 0">Після оплати довідку надішлемо на email.</p>' +
      '</div></div>';
  }
  function expertOpen(id){
    const b = document.getElementById(id); if (!b) return;
    b.querySelector('.vc-expert-btn').style.display = 'none'; b.querySelector('.vc-expert-form').style.display = '';
    const e = b.querySelector('[data-f=email]'), main = document.getElementById('vcEmail');
    if (e && main && main.value && !e.value) e.value = main.value;
    (b.querySelector('[data-f=vin]') || e).focus();
    try{ track('expert_open', { source: b.dataset.src }); }catch(x){}
  }
  async function expertPay(id){
    const b = document.getElementById(id); if (!b) return;
    const f = k => b.querySelector('[data-f=' + k + ']'), m = f('msg'), btn = b.querySelector('.vc-expert-pay');
    const email = (f('email').value || '').trim(), phone = f('phone') ? f('phone').value.trim() : '', vin = f('vin') ? f('vin').value.trim().toUpperCase() : '';
    const fail = t => { m.className = 'msg show msg-err'; m.textContent = t; btn.disabled = false; btn.innerHTML = '<i class="ti ti-credit-card"></i>Оплатити ' + EXPERT_PRICE + ' грн'; };
    if (f('vin') && !/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) return fail('Вкажіть VIN — 17 символів (латиниця й цифри, без I, O, Q)');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail('Вкажіть email — на нього прийде довідка');
    btn.disabled = true; btn.textContent = 'Переходимо до оплати…'; adsUserData(email);
    try{
      const d = await call({ action: 'expert_checkout', q: b.dataset.q, email, phone, vin });
      try{ track('begin_checkout', { value: EXPERT_PRICE, currency: 'UAH', items: [{ item_name: 'vehicle_expert' }] }); }catch(x){}
      const form = document.createElement('form');
      form.method = 'POST'; form.action = 'https://secure.wayforpay.com/pay'; form.acceptCharset = 'utf-8';
      Object.entries(d.form).forEach(([k, v]) => (Array.isArray(v) ? v : [v]).forEach(val => {
        const i = document.createElement('input'); i.type = 'hidden'; i.name = Array.isArray(v) ? k + '[]' : k; i.value = val; form.appendChild(i); }));
      document.body.appendChild(form); form.submit();
    }catch(e){
      if (e.message === 'need_vin' && !f('vin')){
        f('email').closest('.field').insertAdjacentHTML('beforebegin', '<div class="field"><label class="label">VIN авто</label><input class="input" data-f="vin" maxlength="17" placeholder="17 символів" style="text-transform:uppercase"></div>');
        return fail('Для цього номера VIN невідомий — впишіть його, будь ласка');
      }
      fail(e.message === 'too_many' ? 'Забагато замовлень з цього email — спробуйте за годину' : e.message === 'bad_email' ? 'Перевірте email' : 'Оплата тимчасово недоступна. Напишіть на custom@forwardcarua.com');
    }
  }
  (async () => { try{ const sb = await sbReady(); const { data } = await sb.from('service_prices').select('price, active').eq('code', 'vehicle_expert').maybeSingle(); if (data && data.active) EXPERT_PRICE = Number(data.price); }catch(e){} })();

  // наступний логічний крок після перевірки: розмитнення (для ввезених / іноземних VIN) або оформлення купівлі
  function nextStep(r, vin){
    const foreign = (vin && !isUaVin(vin)) || (r && (r.origin === 'import' || (r.vin_info && r.vin_info.country && r.vin_info.country !== 'Україна')));
    const it = (href, ic, t, d) => '<a class="vc-next-it" href="' + href + '"><i class="ti ' + ic + '"></i><div><b>' + t + '</b><div class="text-xs text-muted">' + d + '</div></div><i class="ti ti-chevron-right"></i></a>';
    return '<div class="vc-next no-print"><div class="vc-next-h">Що далі</div>' +
      (foreign ? it('/kalkulyator-rozmytnennya', 'ti-calculator', 'Порахувати розмитнення', 'Мито, акциз і ПДВ за хвилину') : '') +
      it('/zayavka', 'ti-users', foreign ? 'Розмитнити через брокера у вашій області' : 'Митний брокер у вашій області', 'Одна заявка — відповідають кілька брокерів, без дзвінків') +
      (foreign ? '' : it('/rozshyfrovka-vin', 'ti-barcode', 'Розшифрувати VIN', 'Комплектація, двигун, країна збирання — безкоштовно')) +
      '</div>';
  }

  function summary(r){
    if (!r.found && r.wanted && r.wanted.found) return wAlert(r.wanted) + '<p class="text-xs text-muted">У реєстраційних даних МВС за «' + esc(r.q) + '» записів немає — дані з бази транспорту в розшуку.</p>';
    if (!r.found) return notFound(r);
    const v = r.vehicle || {}, L = r.locked || {};
    const flags = [];
    if (r.wanted_flag) flags.push('<span class="vc-flag bad"><b>У базі розшуку МВС</b></span>');
    else if (r.wanted_flag === false) flags.push('<span class="vc-flag ok">Не в розшуку</span>');
    if (r.deregistered) flags.push('<span class="vc-flag bad">Знято з обліку</span>');
    if (r.other_vehicles) flags.push('<span class="vc-flag">Цей номер мали ще ' + r.other_vehicles + ' авто</span>');
    const o = ORIGIN[r.origin];
    const hist = [
      lockTile(r.history_partial ? 'Перший запис з цим номером' : 'Дата першої реєстрації', '12.03.2019', 'calendar-event'),
      lockTile('Змін власника', '3', 'users'),
      o ? lockTile(o[0], '05.08.2018', o[1]) : '',
      L.euro ? lockTile('Екологічний стандарт', 'Євро-5', 'leaf') : '',
      L.ria && !r.ria_teaser ? lockTile('Фото й пробіг з AUTO.RIA', '186 тис. км', 'photo') : '',
    ].join('');
    return '<div class="card vc-card">' +
      '<div class="text-xs text-muted">' + (r.by === 'vin' ? 'VIN ' : 'Номер ') + esc(r.q) + '</div>' +
      (r.ria_teaser && r.ria_teaser.photos && r.ria_teaser.photos.length > 1 ? photoSlot(v) : (realPhoto(r, true) || photoSlot(v))) +
      '<h3 style="margin:.2rem 0 0;font-size:22px">' + (vline(v) || 'Транспортний засіб') + '</h3>' + priceBadge(r) +
      '<div class="vc-meta">Операцій у реєстрі МВС: <b style="color:var(--text)">' + r.events + '</b>' +
        (r.by === 'plate' && /^[А-ЯІЇЄ]{2}\d{4}[А-ЯІЇЄA-Z]{2}$/.test(r.q) ? ' · <a href="/avto/' + encodeURIComponent(r.q) + '">сторінка авто</a>' : '') + (r.plate_via ? '<br>Номер повʼязано з VIN ' + (r.plate_via === 'auto.ria' ? 'за оголошенням на AUTO.RIA' : 'за даними користувачів') + ' (МВС з 07.2026 не публікує номери)' : '') + '</div>' +
      (flags.length ? '<div class="vc-flags">' + flags.join('') + '</div>' : '') + specs(v, r) +
      '<h4 class="vc-h">Історія авто</h4><div class="vc-tiles">' + hist + '</div>' + adTeaser(r) +
      vinBlock(r, false) +
      (r.by === 'plate' ? '<div class="cp-mount" data-compact="1" data-plate="' + esc(r.q) + '"></div>' : '') +
      // останній запис — у повному звіті (у безкоштовній довідці лише замок)
      '<h4 class="vc-h">Останній запис</h4><div class="vc-tiles">' + lockTile('Дата', '14.06.2023', 'calendar') + lockTile('Операція', 'Перереєстрація на нового власника', 'file-text') +
        lockTile('Регіон', 'Київська обл.', 'map-pin') + lockTile('Власник', 'Фізична особа', 'user') + '</div>' +
      '<a class="btn btn-ghost btn-block vc-histbtn" href="#vcBuy" onclick="return VehicleCheck.toBuy()"><i class="ti ti-lock"></i>Історія реєстрацій · ' + (L.history || r.events) + ' ' + plural(L.history || r.events, 'запис', 'записи', 'записів') + '</a>' +
      '</div>' + buyBox(r) + nextStep(r, null) + watchBox(r.q, 'summary') + cvBox(r.by === 'vin' ? r.q : r.q, 'summary', r.by === 'vin' ? !isUaVin(r.q) : (r.origin === 'import' || (r.vin_info && r.vin_info.country && r.vin_info.country !== 'Україна'))) + '<a class="vc-fab" href="#vcBuy" onclick="return VehicleCheck.toBuy()"><i class="ti ti-shopping-cart"></i>Повний звіт' + (isIOS() ? '' : ' · ' + PACKS[1] + ' грн') + '</a>';
  }
  // «Стежити за авто»: безкоштовні сповіщення в Telegram про нові операції МВС і розшук (функція vehicle-watch)
  // iOS-застосунок: стеження зі сповіщеннями на телефон (APNs) замість Telegram
  const iosWatchBox = q => '<div class="card vc-watch no-print" style="margin-top:1rem;display:flex;gap:12px;align-items:center;flex-wrap:wrap">' +
    '<div style="flex:1 1 240px"><b><i class="ti ti-bell-ringing"></i> Стежити за цим авто — безкоштовно</b>' +
    '<div class="text-xs text-muted" style="margin-top:3px">Надішлемо сповіщення на телефон, коли з’явиться нова реєстрація, зняття з обліку чи авто потрапить у розшук МВС.</div>' +
    '<div class="msg" id="vcWatchMsg" style="margin-top:.5rem"></div></div>' +
    '<button type="button" class="btn btn-primary" onclick="VehicleCheck.iosWatch(\'' + esc(q) + '\', this)"><i class="ti ti-bell"></i>Стежити</button></div>';
  function apnsToken(){
    return new Promise(async (resolve, reject) => {
      const P = Capacitor.Plugins.PushNotifications;
      try{ const t = localStorage.getItem('apnsToken'); if (t) return resolve(t); }catch(e){}
      let perm = await P.checkPermissions();
      if (perm.receive === 'prompt' || perm.receive === 'prompt-with-rationale') perm = await P.requestPermissions();
      if (perm.receive !== 'granted') return reject(new Error('denied'));
      const ok = await P.addListener('registration', t => { try{ localStorage.setItem('apnsToken', t.value); }catch(e){} ok.remove(); bad.remove(); resolve(t.value); });
      const bad = await P.addListener('registrationError', e => { ok.remove(); bad.remove(); reject(new Error('reg')); });
      await P.register();
    });
  }
  async function iosWatch(q, btn){
    const m = document.getElementById('vcWatchMsg');
    const say = (t, good) => { if (m){ m.className = 'msg show ' + (good ? 'msg-ok' : 'msg-err'); m.textContent = t; } };
    if (btn) btn.disabled = true;
    try{
      const tok = await apnsToken();
      const res = await fetch(SUPABASE_URL + '/functions/v1/vehicle-watch', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON },
        body: JSON.stringify({ action: 'app', q, apns: tok }) });
      const d = await res.json().catch(() => ({}));
      if (d.error === 'limit') return say('Можна стежити щонайбільше за ' + d.max + ' авто одночасно.');
      if (!res.ok || !d.ok) throw new Error('server');
      say(d.already ? 'Ви вже стежите за ' + q + '.' : 'Стежимо за ' + q + (d.car ? ' (' + d.car + ')' : '') + '. Надішлемо сповіщення, щойно МВС опублікує зміни. Стеження діє ' + (d.days || 180) + ' днів.', true);
      if (btn) btn.innerHTML = '<i class="ti ti-bell-check"></i>Стежимо';
      try{ track('vehicle_watch', { source: 'ios' }); }catch(e){}
    }catch(e){
      if (btn) btn.disabled = false;
      say(e.message === 'denied' ? 'Сповіщення вимкнені. Увімкніть їх для НомерОК у Параметрах iPhone → Сповіщення.' : 'Не вдалося увімкнути стеження. Спробуйте ще раз.');
    }
  }
  const watchBox = (q, src) => !q ? '' : isIOS() ? iosWatchBox(q) : '<div class="card vc-watch no-print" style="margin-top:1rem;display:flex;gap:12px;align-items:center;flex-wrap:wrap">' +
    '<div style="flex:1 1 240px"><b><i class="ti ti-bell-ringing"></i> Стежити за цим авто — безкоштовно</b>' +
    '<div class="text-xs text-muted" style="margin-top:3px">Напишемо в Telegram, коли з’явиться нова реєстрація, зняття з обліку чи авто потрапить у розшук МВС.</div>' +
    '<div class="msg" id="vcWatchMsg" style="margin-top:.5rem"></div></div>' +
    '<button type="button" class="btn btn-tg" onclick="VehicleCheck.watch(\'' + esc(q) + '\', \'' + esc(src) + '\', this)"><i class="ti ti-brand-telegram"></i>Стежити в Telegram</button></div>';
  async function watch(q, src, btn){
    const m = document.getElementById('vcWatchMsg'), tab = window.open('', '_blank');
    if (btn) btn.disabled = true;
    try{
      const res = await fetch(SUPABASE_URL + '/functions/v1/vehicle-watch', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON },
        body: JSON.stringify({ action: 'create', q, source: src }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok || !d.link) throw new Error(d.error || 'error');
      if (tab) tab.location.href = d.link; else location.href = d.link;
      if (m){ m.className = 'msg show msg-ok'; m.innerHTML = 'Відкрийте бота й натисніть <b>Start</b> — стеження увімкнеться. Не відкрився? <a href="' + esc(d.link) + '" target="_blank" rel="noopener">Відкрити Telegram</a>'; }
      try{ if (typeof gtag === 'function') gtag('event', 'vehicle_watch', { source: src }); }catch(e){}
    }catch(e){
      if (tab) tab.close();
      if (m){ m.className = 'msg show msg-err'; m.textContent = e.message === 'too_many' ? 'Забагато запитів. Спробуйте за годину.' : 'Не вдалося увімкнути стеження. Спробуйте ще раз.'; }
    }finally{ if (btn) btn.disabled = false; }
  }
  const plural = (n, a, b, c) => { n = Math.abs(n) % 100; const m = n % 10; return n > 10 && n < 20 ? c : m === 1 ? a : m > 1 && m < 5 ? b : c; };
  function toBuy(){ const b = document.getElementById('vcBuy'); if (b) b.scrollIntoView({ behavior: 'smooth', block: 'start' }); return false; }
  // плаваюча кнопка «Придбати» ховається, коли блок оплати вже на екрані
  function watchFab(){
    const b = document.getElementById('vcBuy'), f = document.querySelector('.vc-fab'); if (!b || !f || !window.IntersectionObserver) return;
    new IntersectionObserver(es => es.forEach(e => f.classList.toggle('hide', e.isIntersecting))).observe(b);
  }

  async function prefill(){
    try{
      const u = await currentUser(); if (!u){ if (isIOS()) iosAcc(null); return; }
      const e = document.getElementById('vcEmail'); if (e && !e.value) e.value = u.email || '';
      const b = await getMyBroker(); isBroker = !!b;
      try{ const sb = await sbReady(); const { data } = await sb.from('vehicle_credits').select('total, used'); cabLeft = (data || []).reduce((a, x) => a + x.total - x.used, 0); }catch(e){}
      if (b || cabLeft > 0){ const cb = document.getElementById('vcCab'); if (cb) cb.style.display = ''; cabButton(); }
      if (isIOS()) iosAcc(u);
      // адміністратор: повний звіт без оплати (сервер теж не списує з адміна — vehicle_check_charge)
      if (typeof isAdmin === 'function' && await isAdmin(u)){
        const btn = document.getElementById('vcBtn');
        if (btn){ btn.dataset.admin = '1'; btn.innerHTML = '<i class="ti ti-shield-check"></i>Відкрити повний звіт · адмін, безкоштовно'; }
        const o = document.getElementById('vcBuyOpts'); if (o) o.style.display = 'none';
        const card = document.getElementById('vcCard'); if (card) card.style.display = 'none';
        const f = document.querySelector('.vc-fab'); if (f) f.innerHTML = '<i class="ti ti-shield-check"></i>Повний звіт · адмін';
      }
    }catch(e){}
  }
  // сторінка /avto/{номер}: довідка вже на сторінці — лише блок покупки повного звіту
  async function mountBuy(el, r){
    if (!el || !r || !r.found) return;
    await loadPrice(); last = r;
    el.innerHTML = buyBox(r) + watchBox(r.q, 'avto'); prefill(); creditBox();
    if (!document.querySelector('.vc-fab')){ document.body.insertAdjacentHTML('beforeend', '<a class="vc-fab" href="#vcBuy" onclick="return VehicleCheck.toBuy()"><i class="ti ti-shopping-cart"></i>Повний звіт' + (isIOS() ? '' : ' · ' + PACKS[1] + ' грн') + '</a>'); watchFab(); }
  }

  const per = n => Math.round(PACKS[n] / n);
  const off = n => Math.round((1 - PACKS[n] / n / PACKS[1]) * 100);
  function packList(){
    const ns = [1, 5, 10, 50].filter(n => PACKS[n]);
    return '<div class="vc-packs" role="radiogroup" aria-label="Кількість звітів">' + ns.map(n =>
      '<label class="vc-pk' + (n === pack ? ' on' : '') + '"><input type="radio" name="vcPack" value="' + n + '"' + (n === pack ? ' checked' : '') + ' onchange="VehicleCheck.setPack(' + n + ')">' +
      '<span class="vc-pk-n"><b>' + (n === 1 ? '1 звіт' : 'Пакет ' + n + ' звітів') + '</b>' + (n === 5 ? '<small>Вигідніше, якщо дивитеся кілька авто</small>' : n === 50 ? '<small>Для автопідбору й брокерів</small>' : n === 1 ? '<small>Лише це авто</small>' : '') + '</span>' +
      '<span class="vc-pk-p"><b>' + per(n) + ' грн</b>' + (n > 1 ? '<small><em>−' + off(n) + '%</em> <s>' + PACKS[1] + ' грн</s></small>' : '<small>за звіт</small>') + '</span></label>').join('') + '</div>' +
      '<p class="text-xs text-muted" style="margin:.4rem 0 0">Пакет: перший звіт — на це авто, решту використаєте для будь-яких інших авто будь-коли.</p>';
  }
  const payLabel = () => (pack > 1 ? 'Оплатити ' + PACKS[pack] + ' грн · ' + pack + ' звітів' : 'Оплатити карткою ' + PACKS[1] + ' грн');
  // вибір перевірки: 69 (за замовчуванням — звичний шлях не змінюється) або 500 (детальна + повний звіт у комплекті)
  function tierPick(t){
    document.querySelectorAll('.vc-tier').forEach(el => { const on = el.dataset.t === t; el.classList.toggle('on', on); el.setAttribute('aria-checked', on ? 'true' : 'false'); });
    const a = document.getElementById('vcTierBasic'), b = document.getElementById('vcTierExpert');
    if (a) a.style.display = t === 'basic' ? '' : 'none';
    if (b){
      b.style.display = t === 'expert' ? '' : 'none';
      if (t === 'expert'){ const x = b.querySelector('.vc-expert'); if (x) expertOpen(x.id); }
    }
    try{ track('tier_pick', { tier: t }); }catch(x){}
  }
  function tierBox(r){
    if (isIOS()) return '';
    return '<div class="vc-tiers" role="radiogroup" aria-label="Оберіть перевірку">' +
      '<div class="vc-tier on" data-t="basic" role="radio" aria-checked="true" tabindex="0" onclick="VehicleCheck.tierPick(\'basic\')" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();VehicleCheck.tierPick(\'basic\')}">' +
        '<div class="vc-tier-top"><b>Повний звіт МВС</b><span class="vc-tier-price">' + PACKS[1] + ' грн</span></div>' +
        '<div class="text-xs text-muted">Історія реєстрацій, VIN, розшук, оголошення — одразу</div></div>' +
      '<div class="vc-tier vc-tier-x" data-t="expert" role="radio" aria-checked="false" tabindex="0" onclick="VehicleCheck.tierPick(\'expert\')" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();VehicleCheck.tierPick(\'expert\')}">' +
        '<span class="vc-tier-badge">Перед купівлею</span>' +
        '<div class="vc-tier-top"><b>Детальна перевірка</b><span class="vc-tier-price">' + EXPERT_PRICE + ' грн</span></div>' +
        '<div class="text-xs text-muted">Повний звіт МВС + обмеження, ДРОРМ, штрафи, виконавчі, обтяження</div></div>' +
      '</div>';
  }
  // ---- iOS-застосунок НомерОК (Capacitor): звіт купується через App Store (StoreKit), перевірка — iap-verify ----
  const IOS_PRODUCT = 'com.forwardcarua.nomerok.report';
  const IOS_PACKS = { 5: 'com.forwardcarua.nomerok.pack5', 10: 'com.forwardcarua.nomerok.pack10' };
  // вхід у кабінет застосунку: на сторінці /app — вкладка «Кабінет», з інших сторінок — перехід туди
  function login(){ if (document.getElementById('pane-account')) window.dispatchEvent(new CustomEvent('nomerok:account')); else location.href = '/app?tab=account'; return false; }
  function iosAcc(u){
    const el = document.getElementById('vcIosAcc'); if (!el) return;
    el.innerHTML = u ? '<div class="text-xs text-muted" style="margin-top:.6rem">Звіти зберігаються в кабінеті (' + esc(u.email || '') + ').</div>' + iosPacks(true)
      : '<div class="text-xs text-muted" style="margin-top:.6rem"><a href="#" onclick="return VehicleCheck.login()">Увійдіть</a>, щоб купувати пакети звітів дешевше й зберігати звіти в кабінеті.</div>';
    if (u) setTimeout(iosPrice, 0);
  }
  function iosPacks(on){
    return on ? '<div class="row" style="gap:8px;margin-top:.6rem">' + Object.keys(IOS_PACKS).map(n =>
      '<button class="btn btn-ghost btn-sm" style="flex:1" id="vcIosPk' + n + '" onclick="VehicleCheck.iosBuy(' + n + ')"><i class="ti ti-package"></i>Пакет ' + n + '<span data-ios-price="' + IOS_PACKS[n] + '"></span></button>').join('') + '</div>' : '';
  }
  function isIOS(){ try{ return !!(window.Capacitor && Capacitor.getPlatform && Capacitor.getPlatform() === 'ios'); }catch(e){ return false; } }
  // Оплачені, але не перевірені покупки App Store: зберігаємо JWS на телефоні й повторюємо перевірку
  // при наступному відкритті застосунку (і для незавершених транзакцій StoreKit). Сервер не зараховує двічі.
  const PEND = 'iapPending';
  function pendGet(){ try{ return JSON.parse(localStorage.getItem(PEND) || '[]'); }catch(e){ return []; } }
  function pendSet(l){ try{ localStorage.setItem(PEND, JSON.stringify(l.slice(0, 20))); }catch(e){} }
  function pendAdd(tx, q){ if (!tx || !tx.jwsRepresentation) return; const l = pendGet().filter(x => x.tx !== String(tx.transactionId)); l.unshift({ jws: tx.jwsRepresentation, tx: String(tx.transactionId || ''), q: q || null, at: Date.now() }); pendSet(l); }
  function iosToast(html){
    let el = document.getElementById('iapToast');
    if (!el){ el = document.createElement('div'); el.id = 'iapToast'; el.style.cssText = 'position:fixed;left:12px;right:12px;bottom:84px;z-index:9999;background:#0F2942;color:#fff;border-radius:14px;padding:12px 14px;font-size:14px;line-height:1.45;box-shadow:0 10px 30px rgba(0,0,0,.25)'; document.body.appendChild(el); }
    el.innerHTML = html + ' <a href="#" style="color:#F59E0B;margin-left:6px" onclick="this.parentNode.remove();return false">OK</a>';
  }
  let recovering = false;
  async function iosRecover(){
    if (recovering || !isIOS()) return; recovering = true;
    try{
      const NP = Capacitor.Plugins.NativePurchases;
      // незавершені транзакції StoreKit (якщо оплату перервано до перевірки)
      try{ if (NP.getUnfinishedTransactions){ const u = await NP.getUnfinishedTransactions(); (u && u.transactions || []).forEach(t => { if (t.jwsRepresentation && !pendGet().some(x => x.tx === String(t.transactionId))) pendAdd(t, null); }); } }catch(e){}
      const list = pendGet(); if (!list.length) return;
      const s = await currentSession().catch(() => null);
      const h = { 'Content-Type': 'application/json', apikey: SUPABASE_ANON }; if (s) h.Authorization = 'Bearer ' + s.access_token;
      let left = list.slice(), done = [];
      for (const it of list){
        let d = null;
        try{ const r = await fetch(SUPABASE_URL + '/functions/v1/iap-verify', { method: 'POST', headers: h, body: JSON.stringify({ jws: it.jws, q: it.q }) }); d = await r.json().catch(() => null); }catch(e){ continue; }
        if (d && (d.token || d.credits)){
          left = left.filter(x => x !== it);
          try{ if (NP.finishTransaction && it.tx) await NP.finishTransaction({ transactionId: it.tx }); }catch(e){}
          if (d.token){ try{ const l = JSON.parse(localStorage.getItem('vcOrders') || '[]'); l.unshift({ t: d.token, q: d.q || it.q, at: Date.now() }); localStorage.setItem('vcOrders', JSON.stringify(l.slice(0, 30))); }catch(e){} }
          done.push(d);
        } else if (d && d.error === 'login_required'){ /* пакет без входу — чекаємо входу в кабінет */ }
        else if (Date.now() - it.at > 30 * 864e5) left = left.filter(x => x !== it);
      }
      pendSet(left);
      const tok = done.find(d => d.token), cr = done.filter(d => d.credits).reduce((a, d) => a + d.credits, 0);
      if (tok) iosToast('Оплачений звіт' + (tok.q ? ' ' + esc(tok.q) : '') + ' готовий. <a href="/zvit-avto?t=' + tok.token + '" style="color:#F59E0B;font-weight:700">Відкрити</a>');
      else if (cr) iosToast('Оплату з App Store зараховано: +' + cr + ' звіт(ів) у кабінеті.');
    }catch(e){} finally{ recovering = false; }
  }
  if (isIOS()){ setTimeout(iosRecover, 2500); document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(iosRecover, 800); }); window.addEventListener('nomerok:iap-pending', iosRecover); }
  function iosBuyBox(r){
    setTimeout(iosPrice, 0);
    return '<div class="card vc-buy" id="vcBuy"><div><h3 style="margin:0 0 .35rem;font-size:18px">Повний звіт про це авто</h3>' +
      '<ul class="text-sm" style="margin:0;padding-left:18px;line-height:1.7"><li>Уся історія реєстрацій з датою, областю й ТСЦ</li><li>VIN і номерні знаки авто</li>' +
      '<li>Тип власника на кожному етапі, зміни кольору й пального</li><li>Подробиці з бази розшуку МВС</li><li>Оголошення з AUTO.RIA: фото, ціна, пробіг</li></ul></div>' +
      '<div class="msg" id="vcMsg" style="margin-top:.75rem"></div>' +
      '<div id="vcCab" style="display:none;margin-top:.75rem"><button class="btn btn-primary btn-block" id="vcBtn" onclick="VehicleCheck.run()"></button><div class="text-xs text-muted" id="vcCabNote" style="margin-top:.4rem"></div></div>' +
      '<button class="btn btn-block" id="vcIosPay" style="margin-top:.75rem;background:var(--blue);color:#fff;font-weight:600" onclick="VehicleCheck.iosBuy()"><i class="ti ti-brand-apple"></i>Купити звіт<span id="vcIosPrice"></span></button>' +
      '<p class="text-xs text-muted" style="margin:.5rem 0 0">Оплата через App Store. Звіт відкриється одразу після покупки.</p><div id="vcIosAcc"></div></div>';
  }
  async function iosPrice(){
    try{
      const NP = Capacitor.Plugins.NativePurchases;
      const ids = [IOS_PRODUCT, ...Object.values(IOS_PACKS)];
      const d = await NP.getProducts({ productIdentifiers: ids });
      (d && d.products || []).forEach(pr => {
        const id = pr.identifier || pr.productIdentifier, txt = ' · ' + (pr.priceString || pr.price);
        if (id === IOS_PRODUCT){ const el = document.getElementById('vcIosPrice'); if (el) el.textContent = txt; }
        document.querySelectorAll('[data-ios-price="' + id + '"]').forEach(el => el.textContent = txt);
      });
    }catch(e){}
  }
  // n: 1 — один звіт (працює й без входу), 5/10 — пакет у кабінет (потрібен вхід)
  async function iosBuy(n){
    n = Number(n) || 1;
    const btn = document.getElementById(n > 1 ? 'vcIosPk' + n : 'vcIosPay'), m = document.getElementById('vcMsg');
    const say = t => { if (m){ m.className = 'msg show msg-err'; m.textContent = t; } };
    if (!last || !btn) return;
    const s = await currentSession().catch(() => null);
    if (n > 1 && !s) return login();
    btn.disabled = true; const label = btn.innerHTML; btn.textContent = 'Відкриваємо App Store…';
    try{
      const NP = Capacitor.Plugins.NativePurchases;
      const tx = await NP.purchaseProduct({ productIdentifier: n > 1 ? IOS_PACKS[n] : IOS_PRODUCT, quantity: 1, autoAcknowledgePurchases: false });
      if (!tx || !tx.jwsRepresentation) throw new Error('no_tx');
      pendAdd(tx, last.q);
      btn.textContent = 'Готуємо звіт…';
      const h = { 'Content-Type': 'application/json', apikey: SUPABASE_ANON };
      if (s) h.Authorization = 'Bearer ' + s.access_token;
      let d = null;
      for (let i = 0; i < 3 && !(d && (d.token || d.credits)); i++){
        try{
          const res = await fetch(SUPABASE_URL + '/functions/v1/iap-verify', { method: 'POST', headers: h, body: JSON.stringify({ jws: tx.jwsRepresentation, q: last.q }) });
          d = await res.json().catch(() => null);
        }catch(e){ await new Promise(r => setTimeout(r, 1500)); }
      }
      if (!d || !(d.token || d.credits)) throw new Error('verify');
      pendSet(pendGet().filter(x => x.tx !== String(tx.transactionId)));
      if (d.credits){
        // кабінет: звіти зараховано в пакет — відкриваємо звіт з пакета, він збережеться в історії
        try{ if (NP.finishTransaction) await NP.finishTransaction({ transactionId: tx.transactionId }); }catch(e){}
        try{ track('purchase', { value: 0, currency: 'UAH', items: [{ item_name: n > 1 ? 'vehicle_pack' + n + '_ios' : 'vehicle_check_ios' }] }); }catch(e){}
        cabLeft = d.left; isBroker = isBroker || false;
        const cb = document.getElementById('vcCab'); if (cb) cb.style.display = '';
        btn.disabled = false; btn.innerHTML = label;
        return run();
      }
      try{ if (NP.finishTransaction) await NP.finishTransaction({ transactionId: tx.transactionId }); }catch(e){}
      try{ const l = JSON.parse(localStorage.getItem('vcOrders') || '[]'); l.unshift({ t: d.token, q: last.q, at: Date.now() }); localStorage.setItem('vcOrders', JSON.stringify(l.slice(0, 30))); }catch(e){}
      try{ track('purchase', { value: 0, currency: 'UAH', items: [{ item_name: 'vehicle_check_ios' }] }); }catch(e){}
      location.href = '/zvit-avto?t=' + d.token;
    }catch(e){
      btn.disabled = false; btn.innerHTML = label;
      const msg = String(e && (e.message || e.code) || '');
      if (/cancel/i.test(msg)) return;
      say(msg === 'verify' ? 'Оплату отримано, але звіт ще не відкрився. Не купуйте повторно: ми вже отримали сповіщення, застосунок повторить спробу сам за кілька хвилин. Якщо звіт не з’явиться — напишіть у Telegram @Dimakrykun95.' : 'Покупка не вдалася. Спробуйте ще раз.');
      if (msg === 'verify') setTimeout(iosRecover, 60000);
    }
  }
  function buyBox(r){
    if (isIOS()) return iosBuyBox(r);
    return '<div class="card vc-buy" id="vcBuy">' + tierBox(r) + '<div id="vcTierExpert" style="display:none">' + expertBox(r.q, 'tier', false, true) + '</div><div id="vcTierBasic"><div><h3 style="margin:0 0 .35rem;font-size:18px">Повний звіт про це авто</h3>' +
      '<ul class="text-sm" style="margin:0;padding-left:18px;line-height:1.7"><li>Уся історія: кожна реєстрація, перереєстрація й зняття з обліку з датою, областю й ТСЦ</li>' +
      '<li>Повний VIN і номерні знаки авто</li><li>Тип власника на кожному етапі (фізична чи юридична особа), зміни кольору, пального, перереєстрації</li>' +
      '<li>Подробиці з бази розшуку МВС: дата, орган поліції, номери кузова й двигуна</li>' +
      (r.ria_teaser ? '<li>Оголошення з AUTO.RIA: ' + (r.ria_teaser.photo_count ? r.ria_teaser.photo_count + ' фото, ' : 'фото, ') + 'ціна, пробіг, місто</li>' : '<li>Пошук оголошень про продаж на AUTO.RIA: фото, ціна, пробіг</li>') + (r.other_vehicles ? '<li>Які інші авто раніше їздили з цим номером</li>' : '') + '</ul></div>' +
      '<div id="vcCredit" style="display:none;margin-top:.9rem"></div>' +
      '<div id="vcBuyOpts" style="margin-top:.9rem">' + packList() + '</div>' +
      '<div class="msg" id="vcMsg" style="margin-top:.75rem"></div>' +
      '<div id="vcCab" style="display:none;margin-top:.75rem"><button class="btn btn-primary btn-block" id="vcBtn" onclick="VehicleCheck.run()"></button><div class="text-xs text-muted" id="vcCabNote" style="margin-top:.4rem"></div></div>' +
      '<div id="vcCard" style="margin-top:.75rem"><div class="field"><label class="label" for="vcEmail">Email для чека й посилання на звіт</label><input class="input" id="vcEmail" type="email" autocomplete="email" placeholder="you@example.com"></div>' +
      '<button class="btn btn-block" id="vcPay" style="background:var(--blue);color:#fff;font-weight:600" onclick="VehicleCheck.payCard()"><i class="ti ti-credit-card"></i>' + payLabel() + '</button>' +
      '<p class="text-xs text-muted" style="margin:.5rem 0 0">WayForPay: Visa, Mastercard, Apple Pay, Google Pay. Звіт відкриється одразу після оплати й прийде на email.</p></div></div></div>';
  }
  // кабінет: кнопка залежить від залишку пакета й вибраної кількості
  let cabLeft = 0, isBroker = false;
  function cabButton(){
    const btn = document.getElementById('vcBtn'), note = document.getElementById('vcCabNote'); if (!btn) return;
    if (btn.dataset.admin) return;
    if (cabLeft > 0){ btn.innerHTML = '<i class="ti ti-ticket"></i>Відкрити звіт · з пакета (залишок ' + cabLeft + ')'; note.textContent = ''; }
    else if (pack > 1){ btn.innerHTML = '<i class="ti ti-wallet"></i>Купити пакет ' + pack + ' звітів з балансу · ' + PACKS[pack] + ' грн'; note.textContent = 'Перший звіт відкриється одразу, решта — на балансі пакета в кабінеті.'; }
    else { btn.innerHTML = '<i class="ti ti-wallet"></i>Списати ' + PACKS[1] + ' грн з балансу кабінету'; note.textContent = ''; }
  }
  function setPack(n){
    pack = n;
    document.querySelectorAll('.vc-pk').forEach(l => l.classList.toggle('on', Number(l.querySelector('input').value) === n));
    const b = document.getElementById('vcPay'); if (b) b.innerHTML = '<i class="ti ti-credit-card"></i>' + payLabel();
    cabButton();
  }
  // картковий пакет у цьому браузері: показуємо залишок і кнопку «з пакета»
  async function creditBox(){
    const c = crGet(), box = document.getElementById('vcCredit'); if (!c || !box) return;
    try{
      const d = await call({ action: 'credits', credit: c.t });
      if (!d.left){ crSet(null); return; }
      box.style.display = '';
      box.innerHTML = '<div class="vc-credit"><div><b>У вашому пакеті ще ' + d.left + ' ' + (d.left === 1 ? 'звіт' : d.left < 5 ? 'звіти' : 'звітів') + '</b><div class="text-xs text-muted">Оплачено раніше — для цього авто нічого платити не треба</div></div>' +
        '<button class="btn btn-primary" id="vcRedeem" onclick="VehicleCheck.redeem()"><i class="ti ti-ticket"></i>Відкрити звіт</button></div>';
      const o = document.getElementById('vcBuyOpts'); if (o) o.style.display = 'none';
      const card = document.getElementById('vcCard'); if (card) card.style.display = 'none';
    }catch(e){}
  }
  async function redeem(){
    const c = crGet(), btn = document.getElementById('vcRedeem'), m = document.getElementById('vcMsg'); if (!c || !last) return;
    btn.disabled = true; btn.textContent = 'Відкриваємо…';
    try{
      const d = await call({ action: 'redeem', credit: c.t, q: last.q });
      try{ const l = JSON.parse(localStorage.getItem('vcOrders') || '[]'); l.unshift({ t: d.token, q: last.q, at: Date.now() }); localStorage.setItem('vcOrders', JSON.stringify(l.slice(0, 30))); }catch(e){}
      if (!d.left) crSet(null);
      location.href = '/zvit-avto?t=' + d.token;
    }catch(e){
      btn.disabled = false; btn.innerHTML = '<i class="ti ti-ticket"></i>Відкрити звіт';
      m.className = 'msg show msg-err'; m.textContent = e.message === 'no_credits' ? 'У пакеті не лишилось звітів — оберіть новий пакет нижче.' : 'Не вдалося відкрити звіт. Спробуйте ще раз.';
      if (e.message === 'no_credits'){ crSet(null); const o = document.getElementById('vcBuyOpts'); if (o) o.style.display = ''; const card = document.getElementById('vcCard'); if (card) card.style.display = ''; }
    }
  }

  // ---- PDF звіту з QR-кодом: QR веде на оригінал звіту на forwardcarua.com (перевірка справжності) ----
  let pdfData = null;
  const loadScript = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  function verifyUrl(r){
    if (r.token && /^[a-f0-9]{40}$/.test(String(r.token))) return 'https://forwardcarua.com/zvit-avto?t=' + r.token;
    const t = new URLSearchParams(location.search).get('t');
    if (r.token === true && t && /^[a-f0-9]{40}$/.test(t)) return 'https://forwardcarua.com/zvit-avto?t=' + t;
    if (r.by === 'plate') return 'https://forwardcarua.com/avto/' + encodeURIComponent(r.q);
    return 'https://forwardcarua.com/perevirka-avto?q=' + encodeURIComponent(r.vin || r.q);
  }
  const prettyUrl = u => { try{ return decodeURI(u); }catch(e){ return u; } };

  function pdfVerdict(r){
    const v = r.verdict; if (!v) return '';
    const c = VC[v.level] || VC.green;
    return '<div style="margin:10px 0;padding:10px 12px;border-radius:8px;background:' + c[0] + ';color:' + c[1] + '"><div style="font-weight:800">' + c[3] + '</div>' +
      (v.reasons.length ? '<div style="font-size:12px;margin-top:4px;line-height:1.45">' + v.reasons.map(x => '• ' + esc(x)).join('<br>') + '</div>' : '') + '</div>';
  }
  function pdfMileage(r){
    const m = r.mileage; if (!m || !m.points || !m.points.length) return '';
    return '<div style="font-size:15px;font-weight:700;margin:16px 0 6px">Пробіг за оголошеннями</div><table style="width:100%;border-collapse:collapse">' +
      m.points.map(p => '<tr><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;width:110px">' + date(p.date) + '</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;font-weight:600">' + p.km + ' тис. км</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;color:#6b7280">' + esc(p.src) + (p.usd ? ' · $' + p.usd : '') + '</td></tr>').join('') + '</table>' +
      (m.rollback ? '<div style="color:#991b1b;font-weight:600;margin-top:4px">Ознака скручування: ' + m.rollback.from + ' → ' + m.rollback.to + ' тис. км</div>' : '');
  }
  function pdfOwner(r){
    if (!(r.owner_mileage || []).length) return '';
    return '<div style="font-size:15px;font-weight:700;margin:16px 0 6px">Пробіг зі слів власника (не перевірено)</div><table style="width:100%;border-collapse:collapse">' +
      r.owner_mileage.map(x => '<tr><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;width:110px">' + date(x.date) + '</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;font-weight:600">' + Number(x.km).toLocaleString('uk-UA') + ' км</td><td style="padding:4px 8px;border-bottom:1px solid #e5e7eb;color:#991b1b">' + esc(x.more) + '</td></tr>').join('') + '</table>';
  }
  function pdfSafety(r){
    const s = r.safety; if (!s || s.none) return '';
    const star = n => n ? n + '/5' : '—';
    return '<div style="font-size:15px;font-weight:700;margin:16px 0 6px">Безпека й відкличні кампанії (США, Канада)</div><div style="font-size:12px;line-height:1.5">' +
      (s.rating ? 'Краш-тест: загалом ' + star(s.rating.overall) + ', фронтальний ' + star(s.rating.front) + ', бічний ' + star(s.rating.side) + ', перекидання ' + star(s.rating.rollover) + '<br>' : '') +
      'Відкличних кампаній у США для моделі й року: <b>' + (s.recalls_total || 0) + '</b>' + ((s.recalls || []).length ? ' — ' + s.recalls.slice(0, 8).map(x => esc(nhUa(x.component)) + ' (' + date(x.date) + ')').join('; ') : '') +
      (s.complaints ? '<br>Скарг власників у США: ' + s.complaints.total + (s.complaints.crash ? ', з аваріями ' + s.complaints.crash : '') : '') +
      (s.ca_total ? '<br>Відкличних кампаній у Канаді: <b>' + s.ca_total + '</b> — ' + (s.ca_recalls || []).slice(0, 8).map(x => esc(nhUa(x.component)) + ' (' + date(x.date) + ')').join('; ') : '') + '</div>';
  }
  function pdfHtml(r, qr, photos){
    const v = r.vehicle || {}, url = verifyUrl(r);
    const row = (k, val) => val || val === 0 ? '<tr><td style="padding:5px 8px;border-bottom:1px solid #e5e7eb;color:#6b7280;width:200px">' + esc(k) + '</td><td style="padding:5px 8px;border-bottom:1px solid #e5e7eb;font-weight:600">' + esc(val) + '</td></tr>' : '';
    const w = r.wanted;
    const wanted = w == null ? '' : '<div style="margin:12px 0;padding:10px 12px;border-radius:8px;font-weight:600;' + (w.found ? 'background:#fee2e2;color:#991b1b">Авто є в базі розшуку МВС' : 'background:#dcfce7;color:#166534">У базі розшуку МВС не значиться') + '</div>';
    const hist = (r.history || []).map(h => '<tr><td style="padding:5px 8px;border-bottom:1px solid #e5e7eb;white-space:nowrap;vertical-align:top">' + date(h.date) + '</td><td style="padding:5px 8px;border-bottom:1px solid #e5e7eb"><div style="font-weight:700;line-height:1.35;margin-bottom:3px">' + esc(cap(h.op) || 'Реєстраційна операція') + '</div><div style="color:#6b7280;font-size:11px;line-height:1.35">' +
      [h.region, h.tsc && /^ТСЦ/.test(h.tsc) ? h.tsc : '', h.owner ? 'власник — ' + h.owner : '', cap(h.color)].filter(Boolean).map(esc).join(' · ') + '</div></td></tr>').join('');
    return '<div style="width:800px;padding:28px 32px;font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#111;background:#fff;box-sizing:border-box">' +
      '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;border-bottom:2px solid #F59E0B;padding-bottom:12px">' +
        '<div><div style="font-size:22px;font-weight:800;color:#0F2942">Номер<span style="color:#F59E0B">ОК</span></div><div style="color:#6b7280;font-size:12px">Перевірка авто за даними МВС · forwardcarua.com/app</div>' +
        '<div style="font-size:20px;font-weight:700;margin-top:14px">Звіт про авто ' + esc(r.q) + '</div><div style="font-size:15px;margin-top:2px">' + vline(v) + '</div>' +
        '<div style="color:#6b7280;font-size:11px;margin-top:6px">Сформовано ' + date(r.checked_at) + '</div></div>' +
        '<div style="text-align:center;width:150px"><img src="' + qr + '" style="width:130px;height:130px;display:block;margin:0 auto"><div style="font-size:10px;color:#6b7280;line-height:1.3;margin-top:4px">Скануйте, щоб відкрити оригінал звіту на forwardcarua.com</div></div></div>' +
      wanted + pdfVerdict(r) +
      '<table style="width:100%;border-collapse:collapse;margin-top:8px">' + row('VIN', r.vin || (r.by === 'plate' ? 'МВС не публікує VIN для реєстрацій до 2021 р.' : '')) + row('Номерні знаки', (r.plates || []).join(', ')) + row('Марка й модель', [v.brand, v.model].filter(Boolean).join(' ')) +
        row('Рік випуску', v.year) + row('Колір', cap(v.color)) + row('Пальне', cap(v.fuel)) + row('Обʼєм двигуна', v.capacity ? v.capacity + ' см³' : '') +
        row('Тип / кузов', [cap(v.kind), cap(v.body)].filter(Boolean).join(', ')) + row('Власна / повна маса', v.own_weight ? v.own_weight + ' / ' + (v.total_weight || '—') + ' кг' : '') +
        row(r.history_partial ? 'Перший запис з цим номером' : 'В Україні з', date(r.first_date)) + row('Змін власника', r.owner_changes) + row('Ввезено з-за кордону', r.imported ? date(r.imported) : '') + row('Екологічний стандарт', r.euro ? r.euro + ' (орієнтовно)' : '') + row('Країна пригону (AUTO.RIA)', r.import_country) +
        (r.market_price && r.market_price.usd ? row('Ринкова ціна (AUTO.RIA)', '≈ $' + Number(r.market_price.usd).toLocaleString('uk-UA') + (r.market_price.low ? ' ($' + r.market_price.low + '–$' + r.market_price.high + ')' : '')) : '') +
        (r.vin_info ? row('Країна виробництва', [r.vin_info.country, r.vin_info.plant_city].filter(Boolean).join(', ')) + row('Виробник', r.vin_info.maker) + row('Модельний рік', r.vin_info.model_year) +
          row('Авто для ринку', r.vin_info.market) + row('Двигун (за VIN)', r.vin_info.engine ? r.vin_info.engine + (r.vin_info.power_hp ? ', ' + r.vin_info.power_hp + ' к.с.' : '') : '') + row('Привід', r.vin_info.drive) + row('Коробка передач', r.vin_info.transmission) : '') +
        (r.ria && r.ria.ad ? row('Пробіг в оголошенні AUTO.RIA', r.ria.ad.mileage_k != null ? r.ria.ad.mileage_k + ' тис. км' : '') + row('Ціна в оголошенні', r.ria.ad.usd ? '$' + r.ria.ad.usd : '') + row('Оголошення від', r.ria.ad.added ? date(String(r.ria.ad.added).slice(0, 10)) : '') : r.ria && r.ria.params ? row('Пробіг у попередньому оголошенні AUTO.RIA', r.ria.params.mileage) : '') + '</table>' +
      pdfMileage(r) + pdfOwner(r) + pdfSafety(r) +
      (hist ? '<div style="font-size:15px;font-weight:700;margin:16px 0 6px">Історія реєстраційних операцій</div><table style="width:100%;border-collapse:collapse">' + hist + '</table>' : '') + (photos || '') +
      '<div style="margin-top:18px;padding-top:10px;border-top:1px solid #e5e7eb;color:#6b7280;font-size:10px;line-height:1.5">Джерело — відкриті дані Головного сервісного центру МВС (data.gov.ua): «Відомості про транспортні засоби та їх власників», «Транспортні засоби в розшуку». ' +
        'Імена, адреси й контакти власників не публікуються. Оригінал звіту: ' + esc(prettyUrl(url)) + '</div></div>';
  }
  async function pdf(){
    const r = pdfData, btn = document.getElementById('vcPdfBtn');
    if (!r) return;
    const label = btn ? btn.innerHTML : '';
    if (btn){ btn.disabled = true; btn.textContent = 'Готуємо PDF…'; }
    try{
      if (typeof PdfSnap === 'undefined') await loadScript('/assets/js/pdf-snap.js');
      if (typeof qrcode !== 'function') await loadScript('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js');
      const q = qrcode(0, 'M'); q.addData(verifyUrl(r)); q.make();
      const blob = await PdfSnap.blob(pdfHtml(r, q.createDataURL(6, 2), await pdfPhotos(r)));
      await window.saveFile(blob, 'Zvit-avto-' + String(r.q).replace(/[^\p{L}\p{N}]+/gu, '') + '.pdf');
      try{ track('vehicle_pdf', {}); }catch(e){}
    }catch(e){ alert('Не вдалося сформувати PDF. Спробуйте ще раз.'); }
    finally{ if (btn){ btn.disabled = false; btn.innerHTML = label; } }
  }

  // VIN для номера, коли МВС його не публікує (реєстрації до 2021 р.): підтягуємо збережений, або власник звіту додає з техпаспорта
  const VIN_SRC = s => ({ owner: 'додано власником звіту', verified: 'додано власником звіту', 'auto.ria': 'з оголошення AUTO.RIA', users: 'за даними користувачів', user: 'додано вами' }[s] || 'не з даних МВС');
  const PV = () => SUPABASE_URL + '/functions/v1/plate-vin';
  function addVinBox(r){
    if (r.vin || r.by !== 'plate') return '';
    setTimeout(() => vinFetch(r), 0);
    return '<div class="card vc-nf no-print" id="vcAddVin"><div class="vc-nf-h"><b>VIN цього авто</b><span>МВС не публікує VIN для реєстрацій до 2021 року</span></div>' +
      '<div class="row" style="gap:8px;flex-wrap:wrap;justify-content:center"><input id="vcAddVinIn" class="input" maxlength="17" placeholder="17 символів з техпаспорта" style="flex:1 1 220px;text-transform:uppercase">' +
      '<button type="button" class="btn btn-primary" onclick="VehicleCheck.addVin()">Додати VIN</button></div>' +
      '<div class="msg" id="vcAddVinMsg" style="margin-top:.5rem"></div><p class="text-xs text-muted" style="margin:.5rem 0 0">VIN є у свідоцтві про реєстрацію та під лобовим склом. Звіримо його з маркою авто, збережемо до звіту й PDF і покажемо розшифрування.</p></div>';
  }
  function vinSet(r, vin, src){
    r.vin = vin; r.vin_source = src; if (pdfData) { pdfData.vin = vin; pdfData.vin_source = src; }
    const box = document.getElementById('vcAddVin'); if (!box) return;
    box.outerHTML = '<div class="card vc-nf" id="vcVinDec"><div class="vc-nf-h"><b>Розшифрування VIN</b></div><p class="text-sm text-muted" style="margin:0">Розшифровуємо…</p></div>';
    vinDecodeInto(vin, src === 'auto.ria' ? 'auto.ria' : src === 'users' ? 'users' : 'owner');
  }
  async function vinFetch(r){
    try{
      const res = await fetch(PV(), { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON }, body: JSON.stringify({ action: 'get', plate: r.q }) });
      const d = await res.json().catch(() => ({}));
      if (d.vin && !r.vin) vinSet(r, d.vin, d.source);
    }catch(e){}
  }
  async function addVin(){
    const r = pdfData, i = document.getElementById('vcAddVinIn'), m = document.getElementById('vcAddVinMsg'); if (!r) return;
    const v = String(i && i.value || '').toUpperCase().replace(/[\s-]/g, '');
    const say = (t, ok) => { if (m){ m.className = 'msg show ' + (ok ? 'msg-ok' : 'msg-err'); m.textContent = t; } };
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(v)) return say('VIN має 17 символів: латинські літери (крім I, O, Q) і цифри.');
    const t = new URLSearchParams(location.search).get('t');
    const h = { 'Content-Type': 'application/json', apikey: SUPABASE_ANON };
    try{ const s = await currentSession(); if (s) h.Authorization = 'Bearer ' + s.access_token; }catch(e){}
    say('Звіряємо VIN…', true);
    try{
      const res = await fetch(PV(), { method: 'POST', headers: h, body: JSON.stringify({ action: 'add', plate: r.q, vin: v, token: t || undefined, check_id: r.id || undefined }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok){
        if (d.error === 'brand_mismatch') return say('Цей VIN належить ' + d.make + ', а за даними МВС авто — ' + d.brand + '. Перевірте VIN.');
        if (res.status === 429) return say('Забагато спроб. Спробуйте пізніше.');
        return say('Не вдалося зберегти VIN. Спробуйте ще раз.');
      }
      try{ track('vehicle_vin_add', { verified: !!d.verified }); }catch(e){}
      vinSet(r, d.vin, d.verified ? 'verified' : 'user');
    }catch(e){ say('Не вдалося зберегти VIN. Спробуйте ще раз.'); }
  }


  // ── нові блоки повного звіту: вердикт, пробіг за оголошеннями, безпека (США) ──
  const VC = { red: ['#fee2e2', '#991b1b', 'alert-octagon', 'Високий ризик'], yellow: ['#fef3c7', '#92400e', 'alert-triangle', 'Є на що звернути увагу'], green: ['#dcfce7', '#166534', 'circle-check', 'Серйозних ризиків не знайдено'] };
  function verdictBlock(r){
    const v = r.verdict; if (!v) return '';
    const c = VC[v.level] || VC.green;
    return '<div style="background:' + c[0] + ';color:' + c[1] + ';border-radius:12px;padding:12px 14px;margin:0 0 1rem"><div style="font-weight:800;font-size:16px;display:flex;gap:8px;align-items:center"><i class="ti ti-' + c[2] + '"></i>' + c[3] + '</div>' +
      (v.reasons.length ? '<ul style="margin:.4rem 0 0 1.1rem;padding:0;font-size:13px;line-height:1.5">' + v.reasons.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '<div style="font-size:13px;margin-top:.3rem">Не в розшуку, ознак скручування пробігу й згадок про ДТП в оголошеннях не знайдено.</div>') + '</div>';
  }
  function mileageBlock(r){
    const m = r.mileage; if (!m || !m.points || !m.points.length) return '';
    const rows = m.points.map((p, i) => { const down = i && p.km < m.points[i - 1].km - 3;
      return '<div class="vc-ev"><div class="vc-dt">' + date(p.date) + '</div><div><b style="' + (down ? 'color:#b91c1c' : '') + '">' + p.km + ' тис. км</b>' + (down ? ' <span class="text-xs" style="color:#b91c1c">менше, ніж раніше</span>' : '') +
        '<div class="text-xs text-muted">' + esc(p.src) + (p.usd ? ' · $' + Number(p.usd).toLocaleString('uk-UA') : '') + '</div></div></div>'; }).join('');
    return '<h3 style="font-size:16px;margin:1.25rem 0 .5rem">Пробіг за оголошеннями (' + m.points.length + ')</h3>' +
      (m.rollback ? '<div class="msg show msg-err" style="margin:0 0 .5rem"><b>Ознака скручування пробігу:</b> ' + m.rollback.from + ' тис. км (' + date(m.rollback.from_date) + ') → ' + m.rollback.to + ' тис. км (' + date(m.rollback.to_date) + ')</div>' : '') +
      '<div class="vc-hist">' + rows + '</div>' + (m.points.length < 2 ? '<p class="text-xs text-muted" style="margin:.4rem 0 0">Поки одне оголошення. Історія пробігу поповнюється з кожним новим оголошенням цього авто.</p>' : '');
  }
  function condNotes(r){
    const ads = [r.ria && r.ria.ad, ...((r.ria && r.ria.history) || [])].filter(Boolean), n = [];
    if (ads.some(a => a.cond && a.cond.dtp === 'mentioned')) n.push('<b>Продавець згадує ДТП, фарбування чи кузовний ремонт</b> — уточніть, що саме ремонтували.');
    else if (ads.some(a => a.cond && a.cond.dtp === 'denied')) n.push('Продавець пише, що авто без ДТП (це слова продавця, не перевірений факт).');
    if (ads.some(a => a.cond && a.cond.repair)) n.push('<b>В оголошенні: потребує ремонту або не на ходу.</b>');
    if (ads.some(a => a.cond && a.cond.checked)) n.push('Авто перевіряли на СТО-партнері AUTO.RIA.');
    if (r.import_country) n.push('Країна пригону (за AUTO.RIA): <b>' + esc(r.import_country) + '</b>.');
    return n.length ? '<div class="card" style="padding:10px 12px;margin-top:.75rem;font-size:13px;line-height:1.55">' + n.join('<br>') + '</div>' : '';
  }
  // вузли з бази NHTSA → українською (перша частина назви до «:»)
  const NH_UA = [[/^AIR ?BAG/, 'Подушки безпеки'], [/^BRAKES?/, 'Гальма'], [/^LIGHT/, 'Освітлення'], [/^FUEL/, 'Паливна система'], [/^SEAT BELTS/, 'Ремені безпеки'], [/^SEATS/, 'Сидіння'], [/^SERVICE BRAKES/, 'Гальма'], [/^PARKING BRAKE/, 'Стоянкове гальмо'],
    [/^STEERING/, 'Кермо'], [/^SUSPENSION/, 'Підвіска'], [/^POWER ?TRAIN/, 'Трансмісія'], [/^ENGINE/, 'Двигун'], [/^FUEL SYSTEM/, 'Паливна система'], [/^ELECTRICAL/, 'Електрика'],
    [/^EQUIPMENT/, 'Обладнання'], [/^EXTERIOR LIGHTING/, 'Зовнішнє освітлення'], [/^VISIBILITY/, 'Оглядовість, скло, дзеркала'], [/^BACK OVER/, 'Камера заднього виду'], [/^STRUCTURE/, 'Кузов'],
    [/^LATCHES|^LOCKS/, 'Замки дверей і кришок'], [/^WHEELS/, 'Колеса'], [/^TIRES/, 'Шини'], [/^VEHICLE SPEED CONTROL/, 'Круїз-контроль, педаль газу'], [/^HYBRID|^ELECTRIC PROPULSION/, 'Гібридна / електрична система'],
    [/^ELECTRONIC STABILITY/, 'Система стабілізації'], [/^FORWARD COLLISION/, 'Система запобігання зіткненню'], [/^LANE DEPARTURE/, 'Утримання смуги'], [/^CHILD SEAT/, 'Дитяче крісло'], [/^UNKNOWN|^OTHER/, 'Інше']];
  const nhUa = c => { const s = String(c || '').toUpperCase(); const f = NH_UA.find(([re]) => re.test(s)); return f ? f[1] : (s ? s.split(':')[0].toLowerCase() : 'Відклична кампанія'); };
  function safetyBlock(r){
    const s = r.safety; if (!s || s.none) return '';
    const star = n => n ? '★'.repeat(n) + '☆'.repeat(5 - n) : '—';
    const rt = s.rating ? '<div class="vc-tiles">' + tile('Краш-тест NHTSA, загалом', star(s.rating.overall), 'shield-check') + tile('Фронтальний удар', star(s.rating.front), 'car-crash') + tile('Бічний удар', star(s.rating.side), 'car-crash') + tile('Перекидання', star(s.rating.rollover), 'rotate') + '</div>' : '';
    const rc = (s.recalls || []).slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))).map(x => '<div class="vc-ev"><div class="vc-dt">' + date(x.date) + '</div><div style="min-width:0"><b>' + esc(nhUa(x.component)) + '</b>' +
      '<details class="text-xs text-muted" style="margin-top:2px"><summary style="cursor:pointer">Детальніше (англ.) · №' + esc(x.id || '') + '</summary><div style="overflow-wrap:anywhere;margin-top:4px">' + esc(x.summary || '') + (x.remedy ? '<br><b>Ремонт:</b> ' + esc(x.remedy) : '') + '</div></details></div></div>').join('');
    const cp = s.complaints ? '<p class="text-sm" style="margin:.6rem 0 0">Скарги власників у США на ' + esc(s.year) + ' ' + esc(title(s.make)) + ' ' + esc(title(s.model)) + ': <b>' + s.complaints.total + '</b>' +
      (s.complaints.crash ? ', з них з аваріями ' + s.complaints.crash : '') + (s.complaints.fire ? ', з пожежами ' + s.complaints.fire : '') +
      (s.complaints.top && s.complaints.top.length ? '. Найчастіше: ' + s.complaints.top.map(t => esc(nhUa(t.component).toLowerCase()) + ' (' + t.n + ')').join(', ') : '') + '.</p>' : '';
    const caL = (s.ca_recalls || []).map(x => '<div class="vc-ev"><div class="vc-dt">' + date(x.date) + '</div><div style="min-width:0"><b>' + esc(nhUa(x.component)) + '</b>' +
      '<details class="text-xs text-muted" style="margin-top:2px"><summary style="cursor:pointer">Детальніше (англ.) · №' + esc(x.id) + '</summary><div style="overflow-wrap:anywhere;margin-top:4px">' + esc(x.summary || '') + '</div></details></div></div>').join('');
    const caB = s.ca_total ? '<h4 class="vc-h">Канада: відкличних кампаній ' + s.ca_total + '</h4><div class="vc-hist">' + caL + '</div>' : '';
    if (!s.recalls_total && !s.complaints && !s.rating) return '<h3 style="font-size:16px;margin:1.25rem 0 .5rem">Відкличні кампанії (Канада)</h3>' + caB + '<p class="text-xs text-muted" style="margin:.4rem 0 0">Джерело — Transport Canada. Чи виконано ремонт саме на цьому авто — уточніть у дилера за VIN.</p>';
    return '<h3 style="font-size:16px;margin:1.25rem 0 .5rem">Безпека й відкличні кампанії (США' + (s.ca_total ? ', Канада' : '') + ')</h3>' + rt +
      (s.recalls_total ? '<p class="text-sm" style="margin:.6rem 0 .4rem">Відкличних кампаній для цієї моделі й року: <b>' + s.recalls_total + '</b>. Чи виконано ремонт саме на цьому авто — уточніть у дилера за VIN.</p><div class="vc-hist">' + rc + '</div>' : '<p class="text-sm" style="margin:.6rem 0 0">Відкличних кампаній у США для цієї моделі й року не знайдено.</p>') + cp +
      caB + '<p class="text-xs text-muted" style="margin:.4rem 0 0">Джерела — NHTSA (США) і Transport Canada, дані за маркою, моделлю й роком; описи кампаній — англійською.</p>';
  }
  function report(r){
    pdfData = r;
    if (!r.found) return summary(r);
    const v = r.vehicle || {};
    const w = r.wanted;
    const wBlock = w == null ? '' : w.found
      ? wAlert(w)
      : '<div class="msg show msg-ok" style="margin:0 0 1rem"><b>У базі розшуку МВС не значиться</b></div>';
    const hist = (r.history || []).slice().reverse().map(h => '<div class="vc-ev"><div class="vc-dt">' + date(h.date) + '</div><div><b>' + esc(cap(h.op) || 'Реєстраційна операція') + '</b>' +
      '<div class="text-xs text-muted">' + [h.region, h.tsc && /^ТСЦ/.test(h.tsc) ? h.tsc : '', h.owner ? 'власник — ' + h.owner : '', h.color ? cap(h.color) : '', h.fuel ? cap(h.fuel) : ''].filter(Boolean).map(esc).join(' · ') + '</div></div></div>').join('');
    const prev = (r.previous_on_plate || []).length ? '<h3 style="font-size:16px;margin:1.25rem 0 .5rem">Інші авто з цим номером раніше</h3>' +
      r.previous_on_plate.map(p => '<div class="card" style="padding:10px 12px;margin-top:8px;font-size:13px"><b>' + vline(p.vehicle || {}) + '</b><div class="text-xs text-muted">' + date(p.from) + ' — ' + date(p.to) + ' · операцій: ' + p.events + '</div></div>').join('') : '';
    return '<div class="modal-title">Звіт про авто</div>' +
      '<div class="modal-sub" style="margin-bottom:.75rem">' + vline(v) + '</div>' + verdictBlock(r) + (realPhoto(r, false) || photoSlot(v)) + priceBadge(r) + wBlock +
      '<div class="text-sm" style="line-height:1.8">' + (r.vin ? 'VIN: <b>' + esc(r.vin) + '</b>' + (r.vin_source ? ' <span class="text-xs text-muted">(' + VIN_SRC(r.vin_source) + ')</span>' : '') + '<br>' : '') +
        ((r.plates || []).length ? 'Номерні знаки: <b>' + r.plates.map(esc).join(', ') + '</b><br>' : '') +
        (r.history_partial ? 'Перший запис з цим номером: ' : 'В Україні з ') + date(r.first_date) + ' · змін власника: <b>' + r.owner_changes + '</b>' + (r.imported ? ' · ввезено ' + date(r.imported) : r.new_in_ua ? ' · новим ' + date(r.new_in_ua) : r.dealer ? ' · з автосалону ' + date(r.dealer) : '') + '</div>' + specs(v, r) + ((r.by === 'plate' ? r.q : (r.plates || [])[0]) ? '<div class="cp-mount" data-compact="1" data-plate="' + esc(r.by === 'plate' ? r.q : r.plates[0]) + '"></div>' : '') +
      (r.euro ? '<div class="vc-tiles" style="margin-top:.75rem">' + tile('Екологічний стандарт', r.euro + (r.euro_note ? ' (' + r.euro_note + ')' : ''), 'leaf') + '</div>' : '') + addVinBox(r) + vinBlock(r, true) + riaBlock(r) + condNotes(r) + mileageBlock(r) + ownerMount(r) + safetyBlock(r) + '<h3 style="font-size:16px;margin:1.25rem 0 .5rem">Історія реєстраційних операцій (' + (r.history || []).length + ')</h3><div class="vc-hist">' + hist + '</div>' + prev +
      '<p class="text-xs text-muted" style="margin:1.25rem 0 0">Перевірено ' + date(r.checked_at) + '. Джерело — відкриті дані Головного сервісного центру МВС («Відомості про транспортні засоби та їх власників», «Транспортні засоби в розшуку») ' +
        (r.data_until ? 'за 2013–' + esc(r.data_until) + ' рр. ' : '') + 'Імена, адреси й контакти власників у відкритих даних не публікуються. ' +
        (r.token ? (Number(r.price) > 0 ? 'Оплачено карткою ' + r.price + ' грн. ' : 'Звіт з пакета. ') + 'Збережіть посилання на цю сторінку.' : r.price > 0 ? 'Списано ' + r.price + ' грн з балансу.' : r.price === 0 ? 'Звіт з пакета або повторний перегляд — без доплати.' : '') + '</p>' +
      expertBox(r.vin || r.q, 'report', false) + nextStep(r, r.vin) + watchBox(r.vin || r.q, 'report') + cvBox(r.vin || r.q, 'report', r.vin ? !isUaVin(r.vin) : r.origin === 'import') + '<div class="row no-print" style="gap:8px;margin-top:1rem"><button class="btn btn-primary" id="vcPdfBtn" onclick="VehicleCheck.pdf()"><i class="ti ti-file-download"></i>Завантажити PDF</button></div>';
  }

  // «Можливо, ви мали на увазі»: схожі номери з реєстру (сплутані О/0, латинські літери, яких немає на номерах)
  async function suggestInto(el, q, replace){
    try{
      const d = await call({ action: 'suggest', q });
      if (!d.items || !d.items.length) return;
      const box = document.createElement('div');
      box.className = 'card'; box.style.cssText = 'margin-top:10px;padding:12px 14px';
      box.innerHTML = '<div class="text-sm" style="margin-bottom:8px"><b>Можливо, ви мали на увазі:</b></div>' + d.items.map(x =>
        '<button type="button" class="btn btn-ghost btn-sm" style="margin:0 6px 6px 0" data-q="' + esc(x.q) + '"><b>' + esc(x.q) + '</b>&nbsp;<span class="text-xs text-muted">' +
        esc([x.brand, x.model, x.year].filter(Boolean).join(' ')) + '</span></button>').join('');
      box.querySelectorAll('[data-q]').forEach(b => b.onclick = () => { const i = document.getElementById('vcQ'); if (i) i.value = b.dataset.q; search(b.dataset.q, el); });
      if (replace){ const m = el.querySelector('.msg'); if (m) m.innerHTML = 'Такого номера в українському форматі немає. На номерах бувають літери А, В, Е, І, К, М, Н, О, Р, С, Т, Х, а на електромобілях і причепах в останній парі бувають і латинські (Z, V, F тощо).'; }
      el.appendChild(box);
    }catch(e){}
  }

  async function search(q, el){
    el = el || document.getElementById('vcRes');
    q = String(q || '').trim();
    if (!q){ el.innerHTML = ''; return; }
    el.innerHTML = '<p class="text-sm text-muted">Шукаємо в реєстраційних даних МВС…</p>';
    await loadPrice();
    try{
      const r = await call({ action: 'summary', q });
      last = r;
      el.innerHTML = summary(r); watchFab();
      if (!r.found && !(r.wanted && r.wanted.found)) suggestInto(el, q);
      loadPhotos(el); if (typeof CarPhotos !== 'undefined') CarPhotos.scan(el);
      try{ track('vehicle_search', { found: r.found }); }catch(e){}
      try{ history.replaceState(null, '', location.pathname + '?q=' + encodeURIComponent(r.q)); }catch(e){}
      if (r.found){ prefill(); creditBox(); }
    }catch(e){
      if (e.message === 'bad_query') suggestInto(el, q, true);
      el.innerHTML = '<div class="msg show msg-err">' + (e.message === 'bad_query' ? 'Введіть номерний знак (наприклад, АА1234ВВ) або VIN із 17 символів.' : e.message === 'unavailable' ? 'Дані оновлюються — спробуйте за кілька хвилин.' : 'Не вдалося виконати пошук. Спробуйте ще раз.') + '</div>';
    }
  }

  async function run(){
    const btn = document.getElementById('vcBtn'), m = document.getElementById('vcMsg');
    const fail = html => { m.className = 'msg show msg-err'; m.innerHTML = html; btn.disabled = false; cabButton(); };
    btn.disabled = true; btn.textContent = 'Формуємо звіт…';
    try{
      if (!btn.dataset.admin && cabLeft <= 0 && pack > 1){
        const pb = await call({ action: 'buy_pack', pack }, true);
        cabLeft = pb.left;
        try{ track('purchase', { value: pb.price, currency: 'UAH', items: [{ item_name: 'vehicle_pack' + pack }] }); }catch(e){}
      }
      const d = await call({ action: 'full', q: last.q }, true);
      if (d.credits_left != null) cabLeft = d.credits_left;
      try{ track('vehicle_check', { value: d.price, currency: 'UAH', repeat: d.repeat }); }catch(e){}
      openReport(d);
      document.getElementById('vcBuy').innerHTML = '<p class="text-sm" style="margin:0">Звіт відкрито й збережено в кабінеті → «Перевірка авто». <a href="#" onclick="VehicleCheck.reopen();return false">Відкрити ще раз</a>' + (cabLeft > 0 ? ' · у пакеті лишилось <b>' + cabLeft + '</b>' : '') + '</p>';
      window.__vcLast = d;
    }catch(e){
      const t = e.message;
      if (t === 'no_credits' || (t === 'server_error' && !isBroker)){ cabLeft = 0; const cb = document.getElementById('vcCab'); if (cb && !isBroker) cb.style.display = 'none'; return fail('У пакеті не лишилось звітів — купіть звіт або новий пакет нижче.'); }
      if (t === 'no_cabinet') return fail('Баланс є лише в кабінеті брокера чи перевізника — оплатіть карткою нижче.');
      if (t === 'balance') return fail('На балансі недостатньо коштів. Оплатіть карткою нижче або поповніть баланс у кабінеті.');
      if (t === 'unauthorized') return fail('Увійдіть у кабінет або оплатіть карткою нижче.');
      fail('Не вдалося сформувати звіт. Спробуйте ще раз.');
    }
  }
  function reopen(){ if (window.__vcLast) openReport(window.__vcLast); }

  async function payCard(){
    const btn = document.getElementById('vcPay'), m = document.getElementById('vcMsg');
    const email = (document.getElementById('vcEmail').value || '').trim();
    adsUserData(email);
    const fail = t => { m.className = 'msg show msg-err'; m.textContent = t; btn.disabled = false; btn.innerHTML = '<i class="ti ti-credit-card"></i>' + payLabel(); };
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail('Вкажіть email — на нього прийде чек, а звіт буде за посиланням');
    btn.disabled = true; btn.textContent = 'Переходимо до оплати…';
    try{
      const d = await call({ action: 'checkout', q: last.q, email, pack });
      try{ const l = JSON.parse(localStorage.getItem('vcOrders') || '[]'); l.unshift({ t: d.token, q: last.q, at: Date.now() }); localStorage.setItem('vcOrders', JSON.stringify(l.slice(0, 30))); }catch(e){}
      try{ track('begin_checkout', { value: PACKS[pack], currency: 'UAH', items: [{ item_name: pack > 1 ? 'vehicle_pack' + pack : 'vehicle_check' }] }); }catch(e){}
      const form = document.createElement('form');
      form.method = 'POST'; form.action = 'https://secure.wayforpay.com/pay'; form.acceptCharset = 'utf-8';
      Object.entries(d.form).forEach(([k, v]) => (Array.isArray(v) ? v : [v]).forEach(val => {
        const i = document.createElement('input'); i.type = 'hidden'; i.name = Array.isArray(v) ? k + '[]' : k; i.value = val; form.appendChild(i); }));
      document.body.appendChild(form); form.submit();
    }catch(e){
      fail(e.message === 'too_many' ? 'Забагато замовлень з цього email — спробуйте за годину' : e.message === 'bad_email' ? 'Перевірте email' : 'Оплата тимчасово недоступна. Напишіть на custom@forwardcarua.com');
    }
  }

  function shell(){
    let o = document.getElementById('vcOverlay');
    if (o) return o;
    o = document.createElement('div'); o.className = 'overlay'; o.id = 'vcOverlay';
    o.innerHTML = '<div class="modal modal-wide"><button class="modal-close" aria-label="Закрити" onclick="document.getElementById(\'vcOverlay\').classList.remove(\'open\')"><i class="ti ti-x"></i></button><div id="vcBody"></div></div>';
    o.addEventListener('click', e => { if (e.target === o) o.classList.remove('open'); });
    document.body.appendChild(o); return o;
  }
  function openReport(r){ shell().classList.add('open'); document.getElementById('vcBody').innerHTML = report(r); loadPhotos(document.getElementById('vcBody')); if (typeof CarPhotos !== 'undefined') CarPhotos.scan(document.getElementById('vcBody')); }

  function mount(el, q){
    if (!el) return;
    el.innerHTML = '<div class="row" style="gap:8px"><input class="input" id="vcQ" placeholder="Номер (АА1234ВВ) або VIN" autocomplete="off" autocapitalize="characters" style="flex:1;min-width:0;text-transform:uppercase">' +
      '<button class="btn btn-ghost" type="button" id="vcCam" aria-label="Сфотографувати номер" title="Сфотографувати номер" style="padding-left:12px;padding-right:12px"><i class="ti ti-camera" style="margin:0"></i></button>' +
      '<button class="btn btn-primary" type="button" id="vcGo"><i class="ti ti-search"></i>Перевірити</button></div>' +
      (/iPhone|iPad/.test(navigator.userAgent) ? '<div class="text-xs text-muted" style="margin-top:6px"><i class="ti ti-scan"></i> Порада: торкніться поля й виберіть «Сканувати текст» — камера iPhone розпізнає номер навіть здалеку й у дощ.</div>' : '') +
      '<div id="vcRes" style="margin-top:1rem"></div>';
    const i = document.getElementById('vcQ'), go = () => search(i.value, document.getElementById('vcRes'));
    document.getElementById('vcGo').onclick = go;
    // номер з камери: скрипт розпізнавання вантажимо лише за потреби
    document.getElementById('vcCam').onclick = async () => {
      try{
        if (typeof PlateScan === 'undefined') await loadScript('/assets/js/plate-scan.js');
        PlateScan.open(plate => { i.value = plate; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); });
      }catch(e){ alert('Камера недоступна — введіть номер вручну.'); }
    };
    i.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    if (q){ i.value = q; go(); }
  }

  async function mountHistory(el){
    if (!el) return;
    el.innerHTML = '<div class="card" style="margin-bottom:1rem" id="vcMount"></div><div id="vcHist" class="text-sm text-muted">Завантаження…</div>';
    mount(document.getElementById('vcMount'));
    try{
      const sb = await sbReady();
      const { data } = await sb.from('vehicle_checks').select('id, created_at, q, price, report').order('created_at', { ascending: false }).limit(50);
      const list = data || [];
      window.__vcHist = list;
      document.getElementById('vcHist').innerHTML = list.length ? '<div class="card-title">Ваші перевірки</div>' + list.map((c, k) => {
        const r = c.report || {}, v = r.vehicle || {};
        return '<div class="cargo-item" style="cursor:pointer" onclick="VehicleCheck.show(' + k + ')"><div class="spread" style="gap:10px;flex-wrap:wrap"><div><b>' + esc(c.q) + '</b> <span class="text-xs text-muted">' + vline(v) + '</span>' +
          '<div class="text-xs" style="margin-top:3px">' + (r.wanted && r.wanted.found ? '⚠️ у розшуку · ' : '') + 'змін власника: ' + (r.owner_changes ?? '—') + '</div></div><div class="text-xs text-muted">' + date(c.created_at) + (Number(c.price) ? ' · ' + c.price + ' грн' : '') + '</div></div></div>';
      }).join('') : 'Перевірок авто ще не було.';
    }catch(e){ document.getElementById('vcHist').textContent = 'Не вдалося завантажити історію.'; }
  }
  function show(k){ const c = (window.__vcHist || [])[k]; if (c) openReport({ ...c.report, price: c.price }); }

  return { addVin, iosBuy, iosRecover, pendAdd, pendDone: tx => pendSet(pendGet().filter(x => x.tx !== String(tx))), iosWatch, isIOS, login, expertOpen, expertPay, expertBox, tierPick, EXPERT_SECTIONS, watch, linkVin, cvBox, cvClick, isUaVin, setPack, redeem, copyVin, crSet, toBuy, mount, mountBuy, loadPhotos, pdf, search, run, payCard, report, summary, reopen, mountHistory, show, loadPrice };
})();
