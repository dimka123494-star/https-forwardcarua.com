/* CMR без реєстрації: форма на /cmr-nakladna. Живий перегляд — iframe /cmr?preview=1, оплата карткою — Edge Function cmr-order,
   готовий документ — /cmr?t=<token>. ?edit=<token> — безкоштовні правки вже оплаченої накладної. Чернетка — у localStorage (cmrDraft). */
(function(){
  const $ = id => document.getElementById(id), root = $('cmrForm'); if (!root) return;
  const EDIT = (new URLSearchParams(location.search).get('edit') || '').match(/^[a-f0-9]{40}$/) ? new URLSearchParams(location.search).get('edit') : '';
  const MAP = { 'А':'A','В':'B','Е':'E','І':'I','К':'K','М':'M','Н':'H','О':'O','Р':'P','С':'C','Т':'T','Х':'X','У':'Y' };
  const plate = s => String(s || '').toUpperCase().replace(/[\s\-–.]/g, '').replace(/[АВЕІКМНОРСТХУ]/g, c => MAP[c]);
  const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };
  let goodsN = 1, price = 100;

  const f = (k, label, ph, o = {}) => '<div class="field"><label class="label" for="cf-' + k + '">' + label + (o.req ? ' <span class="cf-req">*</span>' : '') + '</label>' +
    (o.area ? '<textarea class="input" rows="2" id="cf-' + k + '" maxlength="' + (o.max || 300) + '" placeholder="' + ph + '"></textarea>'
      : '<input class="input" id="cf-' + k + '" type="' + (o.type || 'text') + '" maxlength="' + (o.max || 200) + '" placeholder="' + ph + '" autocomplete="off"' + (o.mode ? ' inputmode="' + o.mode + '"' : '') + '>') + '</div>';
  const row = (...x) => '<div class="field-row">' + x.join('') + '</div>';
  const sec = t => '<h3 class="cf-sec">' + t + '</h3>';
  const good = i => '<div class="cf-good"><div class="text-xs text-muted" style="margin-bottom:6px">Позиція ' + (i + 1) + '</div>' +
    f('g' + i + '_nature', '9 · Назва вантажу', 'Меблі / Furniture', { req: !i }) +
    row(f('g' + i + '_packages', '7 · Кількість місць', '33', { max: 20, mode: 'numeric' }), f('g' + i + '_packing', '8 · Упаковка', 'палети / pallets', { max: 80 })) +
    row(f('g' + i + '_gross', '11 · Вага брутто, кг', '18500', { max: 20, mode: 'decimal' }), f('g' + i + '_volume', '12 · Обʼєм, м³', '82', { max: 20, mode: 'decimal' })) +
    row(f('g' + i + '_stat', '10 · Код УКТЗЕД / HS', '9403', { max: 20 }), f('g' + i + '_marks', '6 · Знаки й номери', '', { max: 80 })) + '</div>';

  root.innerHTML = '<div class="cf-top"><button type="button" class="btn btn-ghost btn-sm" id="cfDemo"><i class="ti ti-wand"></i>Показати приклад</button>' +
      '<button type="button" class="btn-quiet" id="cfClear">Очистити</button></div>' +
    sec('Сторони') +
    f('sender_name', '1 · Відправник', 'Назва компанії', { req: 1 }) + f('sender_address', 'Адреса відправника', 'вулиця, місто, індекс, країна') +
    f('consignee_name', '2 · Одержувач', 'Назва компанії', { req: 1 }) + f('consignee_address', 'Адреса одержувача', 'вулиця, місто, індекс, країна') +
    f('carrier_name', '16 · Перевізник', 'Назва компанії або ФОП', { req: 1 }) + f('carrier_address', 'Адреса перевізника', 'вулиця, місто, індекс, країна') +
    row(f('plate', 'Номер тягача', 'AC1234BB', { req: 1, max: 20 }), f('trailer', 'Номер причепа', 'AC5678XX', { max: 20 })) +
    sec('Маршрут') +
    row(f('taking_place', '4 · Завантаження', 'Луцьк, Україна', { req: 1 }), f('taking_date', 'Дата', '', { type: 'date' })) +
    f('delivery_place', '3 · Розвантаження', 'Варшава, Польща', { req: 1 }) +
    sec('Вантаж') + '<div id="cfGoods">' + good(0) + '</div><button type="button" class="btn btn-ghost btn-sm" id="cfAdd"><i class="ti ti-plus"></i>Ще позиція</button>' +
    '<details class="cf-more"><summary>Додаткові графи: документи, оплата, умови</summary>' +
      f('docs', '5 · Додані документи', 'Invoice №…, packing list, EX-1…', { area: 1, max: 500 }) +
      f('instructions', '13 · Вказівки відправника', 'митне оформлення в…, температура…', { area: 1, max: 500 }) +
      row('<div class="field"><label class="label" for="cf-payment">14 · Оплата перевезення</label><select class="input" id="cf-payment"><option value="frei">Сплачує відправник (Frei)</option><option value="unfrei">Сплачує одержувач (Unfrei)</option></select></div>', f('cod', '15 · Накладений платіж', '', { max: 100 })) +
      f('successive', '17 · Наступні перевізники', '', { max: 300 }) + f('reservations', '18 · Застереження перевізника', 'пошкоджена упаковка, недостача…', { area: 1, max: 500 }) +
      f('special', '19 · Особливі умови', '', { area: 1, max: 500 }) +
    '</details>' +
    sec('Оформлення') +
    row(f('issue_place', '21 · Місце складання', 'Луцьк', { max: 100 }), f('issue_date', 'Дата складання', '', { type: 'date' })) +
    f('number', '№ CMR', 'необовʼязково', { max: 40 });

  const v = k => { const e = $('cf-' + k); return e ? e.value.trim() : ''; };
  const set = (k, x) => { const e = $('cf-' + k); if (e) e.value = x || ''; };
  function addGood(){ if (goodsN >= 4) return; $('cfGoods').insertAdjacentHTML('beforeend', good(goodsN++)); if (goodsN >= 4) $('cfAdd').hidden = true; }
  function read(){
    const goods = [];
    for (let i = 0; i < goodsN; i++){
      const g = k => v('g' + i + '_' + k), x = { marks: g('marks'), packages: g('packages'), packing: g('packing'), nature: g('nature'), stat: g('stat'), gross: g('gross').replace(',', '.'), volume: g('volume').replace(',', '.') };
      if (Object.values(x).some(Boolean)) goods.push(x);
    }
    const party = p => ({ name: v(p + '_name'), address: v(p + '_address') });
    return { number: v('number'), data: { sender: party('sender'), consignee: party('consignee'), carrier: party('carrier'), plate: plate(v('plate')), trailer: plate(v('trailer')),
      delivery_place: v('delivery_place'), taking_place: v('taking_place'), taking_date: v('taking_date'), goods, docs: v('docs'), instructions: v('instructions'), payment: v('payment') || 'frei', cod: v('cod'),
      successive: v('successive'), reservations: v('reservations'), special: v('special'), issue_place: v('issue_place'), issue_date: v('issue_date') } };
  }
  function write(o){
    const d = o.data || {};
    ['sender', 'consignee', 'carrier'].forEach(p => { set(p + '_name', (d[p] || {}).name); set(p + '_address', (d[p] || {}).address); });
    ['plate', 'trailer', 'delivery_place', 'taking_place', 'taking_date', 'docs', 'instructions', 'cod', 'successive', 'reservations', 'special', 'issue_place', 'issue_date'].forEach(k => set(k, d[k]));
    set('payment', d.payment || 'frei'); set('number', o.number);
    const g = d.goods || []; $('cfGoods').innerHTML = good(0); goodsN = 1; $('cfAdd').hidden = false;
    for (let i = 1; i < g.length; i++) addGood();
    g.forEach((x, i) => Object.keys(x).forEach(k => set('g' + i + '_' + k, x[k])));
    if (['docs', 'instructions', 'cod', 'successive', 'reservations', 'special'].some(k => d[k]) || d.payment === 'unfrei') root.querySelector('.cf-more').open = true;
  }
  const DEMO = { number: '125/26', data: { sender: { name: 'ТОВ «Приклад Меблі»', address: 'вул. Промислова, 1, 43000 Луцьк, UA — Україна' }, consignee: { name: 'Przykład Meble sp. z o.o.', address: 'ul. Przykładowa 10, 00-001 Warszawa, PL — Polska' },
    carrier: { name: 'ФОП Приклад І. І.', address: 'вул. Транспортна, 5, 45000 Ковель, UA — Україна' }, plate: 'AC1234BB', trailer: 'AC5678XX', taking_place: 'Луцьк, UA — Україна', taking_date: today(), delivery_place: 'Warszawa, PL — Polska',
    goods: [{ marks: '', packages: '33', packing: 'палети / pallets', nature: 'Меблі деревʼяні / Wooden furniture', stat: '9403', gross: '18500', volume: '82' }], docs: 'Invoice № 15, packing list, EX-1', instructions: 'Митне оформлення: Warszawa', payment: 'frei', cod: '', successive: '', reservations: '', special: '', issue_place: 'Луцьк', issue_date: today() } };

  /* живий перегляд */
  const fr = $('cmrPrev'); let ready = false, timer, demo = false;
  const send = () => { if (ready && fr.contentWindow) fr.contentWindow.postMessage({ cmr: read() }, location.origin); };
  window.addEventListener('message', e => {
    if (e.origin !== location.origin || e.source !== fr.contentWindow || !e.data) return;
    if (e.data.cmrReady){ ready = true; send(); }
    if (e.data.cmrHeight) fr.style.height = e.data.cmrHeight + 'px';
  });
  fr.src = '/cmr?preview=1';
  function changed(){ clearTimeout(timer); timer = setTimeout(() => { send(); if (!EDIT && !demo) try{ localStorage.setItem('cmrDraft', JSON.stringify(read())); }catch(e){} }, 250); }
  let started = false;
  root.addEventListener('input', e => { demo = false; e.target.classList.remove('cf-bad'); if (!started){ started = true; try{ track('cmr_form_start', {}); }catch(x){} } changed(); });
  root.addEventListener('change', changed);
  $('cfAdd').onclick = () => { addGood(); changed(); };
  $('cfDemo').onclick = () => {
    const c = read().data; if (!demo && (c.sender.name || c.consignee.name || c.carrier.name) && !confirm('Замінити введені дані прикладом?')) return;
    write(DEMO); demo = true; send(); try{ track('cmr_demo', {}); }catch(e){}
    if (window.innerWidth < 960) fr.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const blank = () => write({ data: { taking_date: today(), issue_date: today() } });
  $('cfClear').onclick = () => { if (!demo && !confirm('Очистити всі поля?')) return; blank(); demo = false; try{ localStorage.removeItem('cmrDraft'); }catch(e){} send(); };

  /* перевірка й оплата */
  const REQ = [['sender_name', 'відправник'], ['consignee_name', 'одержувач'], ['carrier_name', 'перевізник'], ['plate', 'номер тягача'], ['taking_place', 'місце завантаження'], ['delivery_place', 'місце розвантаження'], ['g0_nature', 'назва вантажу']];
  const msg = $('cfMsg'), btn = $('cfPay'), say = (t, ok) => { msg.className = 'msg show ' + (ok ? 'msg-ok' : 'msg-err'); msg.textContent = t; };
  const label = () => EDIT ? '<i class="ti ti-device-floppy"></i>Зберегти правки' : '<i class="ti ti-credit-card"></i>Оплатити ' + price + ' грн і завантажити';
  function valid(){
    const miss = REQ.filter(([k]) => !v(k)); REQ.forEach(([k]) => $('cf-' + k).classList.toggle('cf-bad', !v(k)));
    if (miss.length){ say('Заповніть: ' + miss.map(x => x[1]).join(', ')); $('cf-' + miss[0][0]).scrollIntoView({ behavior: 'smooth', block: 'center' }); $('cf-' + miss[0][0]).focus({ preventScroll: true }); return false; }
    // залишки прикладу не продаємо: сторони мають бути справжні
    const left = ['sender', 'consignee', 'carrier'].filter(k => v(k + '_name') === DEMO.data[k].name || (v(k + '_address') && v(k + '_address') === DEMO.data[k].address));
    if (demo || left.length){ say('У формі ще дані прикладу' + (demo ? '' : ': ' + left.map(k => ({ sender: 'відправник', consignee: 'одержувач', carrier: 'перевізник' })[k]).join(', ')) + '. Замініть їх своїми.'); left.forEach(k => $('cf-' + k + '_name').classList.add('cf-bad')); return false; }
    return true;
  }
  const ERR = { bad_email: 'Перевірте email', incomplete: 'Заповніть обовʼязкові поля', too_many: 'Забагато спроб, спробуйте за годину', edit_closed: 'Строк безкоштовних правок минув', unavailable: 'Оплата тимчасово недоступна', not_configured: 'Оплата тимчасово недоступна' };
  const api = async b => { const r = await fetch(SUPABASE_URL + '/functions/v1/cmr-order', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON }, body: JSON.stringify(b) }); const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(ERR[d.error] || 'Не вдалося виконати запит. Спробуйте ще раз або напишіть нам.'); return d; };
  btn.onclick = async () => {
    if (!valid()) return;
    const cur = read(), email = $('cfEmail').value.trim();
    if (!EDIT && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)){ say('Вкажіть email — на нього надішлемо посилання на накладну'); $('cfEmail').focus(); return; }
    btn.disabled = true; msg.className = 'msg'; btn.textContent = EDIT ? 'Зберігаємо…' : 'Переходимо до оплати…';
    try{
      if (EDIT){ await api({ action: 'save', token: EDIT, number: cur.number, data: cur.data }); location.href = '/cmr?t=' + EDIT; return; }
      try{ localStorage.setItem('cmrDraft', JSON.stringify(cur)); adsUserData(email); track('begin_checkout', { value: price, currency: 'UAH', items: [{ item_name: 'cmr' }] }); }catch(e){}
      const d = await api({ action: 'checkout', email, number: cur.number, data: cur.data });
      const form = document.createElement('form'); form.method = 'POST'; form.action = 'https://secure.wayforpay.com/pay'; form.acceptCharset = 'utf-8';
      Object.entries(d.form).forEach(([k, x]) => (Array.isArray(x) ? x : [x]).forEach(y => { const i = document.createElement('input'); i.type = 'hidden'; i.name = Array.isArray(x) ? k + '[]' : k; i.value = y; form.appendChild(i); }));
      document.body.appendChild(form); form.submit();
    }catch(e){ say(e.message === 'Failed to fetch' || e.message === 'Load failed' ? 'Немає звʼязку. Перевірте інтернет і спробуйте ще раз.' : e.message); btn.disabled = false; btn.innerHTML = label(); }
  };
  // повернення кнопкою «Назад» зі сторінки оплати
  window.addEventListener('pageshow', e => { if (e.persisted){ btn.disabled = false; btn.innerHTML = label(); } });

  (async () => {
    blank();
    if (EDIT){
      $('cfEmailBox').hidden = true; document.querySelectorAll('.cf-new').forEach(e => e.remove()); $('cfTitle').textContent = 'Виправити CMR';
      btn.innerHTML = label(); btn.disabled = true;
      try{ const d = await api({ action: 'get', token: EDIT }); if (d.status !== 'paid') throw new Error('Цю накладну ще не оплачено'); if (!d.editable) throw new Error(ERR.edit_closed); write(d); btn.disabled = false; }catch(e){ say(e.message); }
    } else {
      try{ const o = JSON.parse(localStorage.getItem('cmrDraft') || 'null'); if (o && o.data) write(o); }catch(e){}
      btn.innerHTML = label();
      try{ const p = (await servicePrices()).find(x => x.code === 'cmr'); if (p){ price = Number(p.price); btn.innerHTML = label(); } }catch(e){}
      try{ const u = await currentUser(); if (u && !$('cfEmail').value) $('cfEmail').value = u.email || ''; }catch(e){}
    }
    send();
  })();
})();
