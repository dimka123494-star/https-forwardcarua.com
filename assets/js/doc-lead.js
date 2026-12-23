/* doc-lead.js — заявка перевізника без реєстрації (/rmpd, /sent, /perevirka-rmpd).
   <div id="forma" data-lead="rmpd|sent|rmpd_fix"></div> → форма → Edge Function doc-lead → таблиця doc_leads, адміну приходить Telegram і лист. */
const DocLead = (() => {
  const T = {
    rmpd: { h: 'Замовити RMPD без реєстрації', sub: 'Потрібні лише авто, маршрут і телефон. Решту уточнить оператор.', btn: 'Надіслати заявку', price: 'rmpd', icon: 'ti-file-certificate' },
    sent: { h: 'Доповнити SENT без реєстрації', sub: 'Залиште авто й телефон. Ключ KD-… оператор попросить особисто.', btn: 'Надіслати заявку', price: 'sent', icon: 'ti-map-pin-check' },
    rmpd_fix: { h: 'Є помилка в RMPD? Розберемося', sub: 'Напишіть, що показала форма 406. Оператор підкаже, що виправити.', btn: 'Надіслати оператору', icon: 'ti-tool' }
  };
  const ERR = { bad_plate: 'Перевірте номер авто: лише літери й цифри, наприклад AC1234BB.', bad_phone: 'Перевірте номер телефону.', bad_route: 'Вкажіть, звідки й куди їдете.',
    ru_blocked: 'Сервіс недоступний для контактів із Росії.', too_many: 'Забагато заявок за годину. Зателефонуйте: +38 093 110 46 62.' };
  const CYR = { 'А':'A','В':'B','С':'C','Е':'E','Н':'H','І':'I','К':'K','М':'M','О':'O','Р':'P','Т':'T','Х':'X','У':'Y' };
  const latin = s => String(s || '').toUpperCase().replace(/[АВСЕНІКМОРТХУ]/g, c => CYR[c]).replace(/[\s.\-]/g, '');
  const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const fld = (id, label, attrs, hint) => '<div class="field"><label class="label" for="dl-' + id + '">' + label + '</label><input class="input" id="dl-' + id + '" ' + attrs + '>' + (hint ? '<div class="hint">' + hint + '</div>' : '') + '</div>';

  function html(k){
    const t = T[k];
    return '<form class="card dl-card" novalidate><h2 class="dl-h">' + t.h + '</h2><p class="text-sm text-muted" style="margin:0 0 1rem">' + t.sub + '</p>' +
      '<div class="field-row dl-2">' + fld('plate', 'Номер авто *', 'autocomplete="off" maxlength="14" placeholder="AC1234BB" style="text-transform:uppercase"') +
        fld('trailer', 'Причіп', 'autocomplete="off" maxlength="14" placeholder="якщо є" style="text-transform:uppercase"') + '</div>' +
      (k === 'rmpd' ? '<div class="field-row dl-2">' + fld('from', 'Звідки *', 'autocomplete="off" maxlength="120" placeholder="Львів"') + fld('to', 'Куди *', 'autocomplete="off" maxlength="120" placeholder="Варшава"') + '</div>' : '') +
      (k === 'sent' ? fld('num', 'Номер SENT', 'autocomplete="off" maxlength="40" placeholder="SENT…"', 'Немає під рукою — залиште порожнім.') : '') +
      (k === 'rmpd_fix' ? fld('num', 'Номер RMPD', 'autocomplete="off" maxlength="40" placeholder="RMPD…"') : '') +
      (k !== 'rmpd_fix' ? fld('date', 'Дата вʼїзду в Польщу', 'type="date" min="' + today() + '"') : '') +
      '<div class="field"><label class="label" for="dl-note">' + (k === 'rmpd_fix' ? 'Що показала перевірка' : 'Коментар') + '</label><textarea class="input" id="dl-note" rows="2" maxlength="600" placeholder="' + (k === 'rmpd_fix' ? 'Наприклад: помилка 500 або заявка неактивна' : 'Вантаж, коли будете на кордоні') + '"></textarea></div>' +
      '<div class="field-row">' + fld('phone', 'Телефон *', 'type="tel" name="phone" autocomplete="tel" inputmode="tel" maxlength="20" placeholder="+380 98 123 45 67"') +
        '<div class="field"><label class="label" for="dl-via">Де відповісти</label><select class="input" id="dl-via"><option value="telegram">Telegram</option><option value="viber">Viber</option><option value="whatsapp">WhatsApp</option><option value="call">Зателефонувати</option></select></div></div>' +
      '<input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px;opacity:0">' +
      '<div class="msg" role="alert"></div>' +
      '<button class="btn btn-primary btn-block" type="submit" style="margin-top:12px;padding:13px"><i class="ti ' + t.icon + '"></i>' + t.btn + '</button>' +
      '<p class="hint" style="text-align:center">' + (t.price ? '<strong><span data-price="' + t.price + '">450</span> грн</strong>, карткою після перевірки даних. Не подамо — повернемо гроші. ' : '') + 'Оператор працює щодня 8:00–22:00.</p>' +
      '<p class="hint" style="text-align:center;margin-top:0">Надсилаючи, ви погоджуєтесь з <a href="/terms" target="_blank" rel="noopener">офертою</a> та <a href="/terms#privacy" target="_blank" rel="noopener">обробкою даних</a>.</p></form>';
  }

  function mount(box){
    const k = box.dataset.lead, t = T[k]; if (!t || box.dataset.done) return; box.dataset.done = '1';
    box.innerHTML = html(k);
    const form = box.querySelector('form'), q = id => form.querySelector('#dl-' + id), v = id => { const e = q(id); return e ? e.value.trim() : ''; };
    const msg = form.querySelector('.msg'), btn = form.querySelector('button[type=submit]'), label = btn.innerHTML;
    const fail = (t, id) => { msg.className = 'msg show msg-err'; msg.textContent = t; if (id && q(id)) q(id).focus(); btn.disabled = false; btn.innerHTML = label; };
    let started = false;
    form.addEventListener('input', () => { if (!started){ started = true; try{ track('doc_lead_start', { kind: k }); }catch(e){} } });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      const plate = latin(v('plate')), digits = v('phone').replace(/\D/g, '');
      if (plate.length < 4 || !/\d/.test(plate)) return fail(ERR.bad_plate, 'plate');
      if (k === 'rmpd' && !v('from')) return fail(ERR.bad_route, 'from');
      if (k === 'rmpd' && !v('to')) return fail(ERR.bad_route, 'to');
      if (k === 'rmpd_fix' && !v('note')) return fail('Напишіть, що показала перевірка.', 'note');
      if (digits.length < 10) return fail(ERR.bad_phone, 'phone');
      msg.className = 'msg'; btn.disabled = true; btn.textContent = 'Надсилаємо…';
      const u = new URLSearchParams(location.search);
      try{
        const res = await fetch(SUPABASE_URL + '/functions/v1/doc-lead', { method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON },
          body: JSON.stringify({ kind: k, plate, trailer: v('trailer'), route_from: v('from'), route_to: v('to'), entry_date: v('date'), doc_number: v('num'), note: v('note'), phone: v('phone'), contact_via: v('via'),
            website: form.elements.website.value, source: [location.pathname, u.get('utm_campaign'), u.get('gclid') ? 'ads' : ''].filter(Boolean).join(' · ') }) });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) return fail(ERR[d.error] || 'Не вдалося надіслати. Спробуйте ще раз або зателефонуйте: +38 093 110 46 62.', d.error === 'bad_plate' ? 'plate' : d.error === 'bad_phone' ? 'phone' : '');
        try{ track('doc_lead', { id: 'lead-' + d.id, kind: k, test: /ТЕСТ-CLAUDE/.test(v('note')) }); }catch(e){}
        const tg = 'https://t.me/Dimakrykun95?text=' + encodeURIComponent('Добрий день! Моя заявка з сайту №' + d.id + ', авто ' + plate);
        box.innerHTML = '<div class="card dl-card" style="text-align:center"><i class="ti ti-circle-check" style="font-size:44px;color:var(--green)"></i><h2 class="dl-h">Заявку №' + Number(d.id) + ' прийнято</h2>' +
          '<p class="text-sm text-muted">' + (t.price ? 'Оператор уточнить решту даних і надішле рахунок. Після оплати подамо заявку.' : 'Оператор звʼяжеться з вами й підкаже, що виправити.') + ' Працюємо щодня 8:00–22:00 за Києвом.</p>' +
          '<p class="text-sm text-muted">Щоб прискорити, надішліть у Telegram фото техпаспорта й CMR.</p>' +
          '<a class="btn rm-tg btn-block" style="margin-top:12px" target="_blank" rel="noopener" href="' + tg + '"><i class="ti ti-brand-telegram"></i>Надіслати документи в Telegram</a>' +
          '<a class="btn btn-ghost btn-block" style="margin-top:8px" href="tel:+380931104662"><i class="ti ti-phone"></i>+38 093 110 46 62</a></div>';
        box.scrollIntoView({ block: 'center' });
      }catch(err){ fail('Немає звʼязку. Перевірте інтернет і спробуйте ще раз.'); }
    });
    // нижня панель на телефоні не має перекривати форму
    const bar = document.querySelector('.rm-sticky');
    if (bar && 'IntersectionObserver' in window) new IntersectionObserver(es => { bar.style.visibility = es[0].isIntersecting ? 'hidden' : ''; }).observe(box);
  }
  document.querySelectorAll('[data-lead]').forEach(mount);
  return { mount, latin };
})();
