/* Калькулятор податку з продажу авто фізособою з 1.01.2027 (закон № 5064-IX, «правило 183 днів»).
   Ставки: 1-й продаж за рік і ≥183 днів володіння — 0%; 2-й продаж і ≥183 днів — 5%;
   1-й або 2-й продаж і <183 днів — 18%; 3-й і наступні — 18%. Військовий збір 5% (військовослужбовцям 1,5%) — коли є ПДФО.
   База — уся сума продажу, але не менша за середньоринкову / ринкову вартість. Успадковані авто — без вимоги 183 днів.
   Дата реєстрації: з техпаспорта (основне) або підказка з відкритих даних МВС (функція own-since). */
(function () {
  const FN = (typeof SUPABASE_URL !== 'undefined' ? SUPABASE_URL : 'https://ecdfpqhbaqjqurzedunh.supabase.co') + '/functions/v1/own-since';
  const DAY = 864e5, START = '2027-01-01';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const money = (n) => Math.round(n).toLocaleString('uk-UA').replace(/,/g, ' ') + ' грн';
  const dmy = (d) => d.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' });
  const ymd = (d) => d.toISOString().slice(0, 10);
  const today = () => { const n = new Date(); return ymd(new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()))); };
  const track = (n, p) => { try { gtag('event', n, p || {}); } catch (e) {} };

  function calc() {
    const reg = $('st-reg').value, sale = $('st-sale').value || today();
    const order = Number($('st-order').value), inh = $('st-inh').checked, mil = $('st-mil').checked;
    const price = Number($('st-price').value) || 0, market = Number($('st-market').value) || 0;
    const out = $('st-out');
    if (!reg && !inh) { out.innerHTML = '<div class="msg">Вкажіть дату реєстрації авто на вас — її видно у свідоцтві про реєстрацію (техпаспорті).</div>'; return; }
    const dReg = reg ? new Date(reg + 'T00:00:00Z') : null, dSale = new Date(sale + 'T00:00:00Z');
    if (dReg && dSale < dReg) { out.innerHTML = '<div class="msg">Дата продажу раніша за дату реєстрації — перевірте дати.</div>'; return; }
    const days = dReg ? Math.floor((dSale - dReg) / DAY) : null;
    const free = dReg ? new Date(dReg.getTime() + 183 * DAY) : null;
    const long = inh || days >= 183;
    let rate, why;
    if (order >= 3) { rate = 18; why = 'третій і наступні продажі за рік оподатковуються за ставкою 18%'; }
    else if (!long) { rate = 18; why = 'авто у власності менше 183 днів'; }
    else if (order === 2) { rate = 5; why = 'другий продаж за рік, авто у власності 183 дні або більше'; }
    else { rate = 0; why = inh ? 'перший продаж за рік; для успадкованого авто вимога 183 днів не діє' : 'перший продаж за рік, авто у власності 183 дні або більше'; }
    const wz = rate ? (mil ? 1.5 : 5) : 0;
    const base = Math.max(price, market);
    const pdfo = base * rate / 100, mz = base * wz / 100;
    let h = '';
    if (sale < START) h += '<div class="msg" style="margin-bottom:10px">Продаж до 1 січня 2027 року — діють старі правила: перший продаж легкового авто за рік не оподатковується незалежно від строку володіння. Нижче розрахунок за правилами 2027 року.</div>';
    h += '<div class="card" style="border-color:' + (rate ? 'rgba(180,83,9,.4)' : 'rgba(4,120,87,.4)') + '">' +
      '<div class="text-sm text-muted">' + (rate ? 'Податок при продажу' : 'Податку не буде') + '</div>' +
      '<div class="stat-val" style="color:' + (rate ? 'var(--amber)' : 'var(--green)') + ';margin:.3rem 0">' + (rate ? (base ? money(pdfo + mz) : rate + '% + ' + wz + '%') : '0 грн') + '</div>' +
      '<p class="text-sm" style="margin:0">' + esc(why[0].toUpperCase() + why.slice(1)) + '.</p>';
    if (rate && base) h += '<p class="text-sm" style="margin:.5rem 0 0">ПДФО ' + rate + '% — ' + money(pdfo) + ', військовий збір ' + wz + '% — ' + money(mz) + ' від бази ' + money(base) + (market > price ? ' (ринкова вартість, бо вона більша за ціну продажу)' : '') + '.</p>';
    if (dReg) h += '<p class="text-sm" style="margin:.5rem 0 0">Авто у вашій власності: <b>' + days + ' дн.</b> Без податку (як перший продаж за рік) можна продати з <b>' + dmy(free) + '</b>.</p>';
    if (!inh && dReg && days < 183 && order <= 2) {
      const wait = 183 - days;
      h += '<p class="text-sm" style="margin:.5rem 0 0;color:var(--green)"><b>Порада:</b> якщо зачекати ще ' + wait + ' дн., ' + (order === 1 ? 'податку не буде зовсім' : 'ставка буде 5% замість 18%') + (base ? ' — економія ' + money(pdfo + mz - (order === 1 ? 0 : base * (5 + (mil ? 1.5 : 5)) / 100)) : '') + '.</p>';
    }
    if (rate && !base) h += '<p class="text-xs text-muted" style="margin:.5rem 0 0">Вкажіть ціну продажу, щоб побачити суму в гривнях.</p>';
    h += '</div>';
    h += '<div class="card" style="margin-top:10px"><b>Що далі</b><ul class="text-sm" style="margin:.5rem 0 0;padding-left:1.1rem">' +
      '<li>Податок рахують від усієї суми продажу, але не менше за ринкову вартість авто. <a href="https://brokservisavto.com/otsinka" target="_blank" rel="noopener" onclick="SaleTax.go(\'otsinka\')">Офіційна оцінка ринкової вартості</a> — щоб база була підтверджена документом.</li>' +
      '<li><a href="https://dohovir-na-avto.com/" target="_blank" rel="noopener" onclick="SaleTax.go(\'dohovir\')">Договір купівлі-продажу авто</a> — у договорі вказують і черговість продажу за рік.</li>' +
      '<li>Якщо продаєте фізособі, податок сплачуєте самі: декларація — до 1 травня наступного року, оплата — до 1 серпня. Якщо купує компанія або ФОП, податок утримує покупець.</li>' +
      '<li><a href="/perevirka-avto" onclick="SaleTax.go(\'check\')">Перевірити авто покупцеві</a> — історія реєстрацій МВС і розшук.</li></ul></div>';
    h += '<p class="text-xs text-muted" style="margin-top:10px">Розрахунок орієнтовний, за законом № 5064-IX. Це не податкова консультація: у складних випадках (кілька продажів, спільна власність, продаж через довіреність) зверніться до бухгалтера.</p>';
    out.innerHTML = h;
    track('sale_tax_calc', { rate: rate, days: days, order: order });
  }

  async function lookup() {
    const q = $('st-q').value.trim(), msg = $('st-qmsg');
    if (!q) { msg.textContent = 'Введіть номер або VIN.'; return; }
    msg.textContent = 'Шукаю в даних МВС…';
    try {
      const r = await (await fetch(FN, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ q }) })).json();
      track('sale_tax_lookup', { found: !!r.found });
      if (r.error === 'bad_query') { msg.textContent = 'Не схоже на номер чи VIN. Приклад: АА1234ВВ.'; return; }
      if (!r.found || !r.date) { msg.innerHTML = 'У відкритих даних МВС цього авто немає. Вкажіть дату реєстрації з техпаспорта.'; return; }
      $('st-reg').value = r.date;
      msg.innerHTML = 'Остання реєстрація на власника в даних МВС: <b>' + dmy(new Date(r.date + 'T00:00:00Z')) + '</b>' + (r.op ? ' (' + esc(r.op.toLowerCase()) + ')' : '') + '. ' +
        '<b>Звірте з техпаспортом:</b> відкриті дані МВС оновлюються із запізненням, і якщо авто купили в останні місяці, цієї реєстрації там може ще не бути.';
      calc();
    } catch (e) { msg.textContent = 'Не вдалося отримати дані. Вкажіть дату з техпаспорта.'; }
  }

  function mount(el) {
    el.innerHTML =
      '<div class="card">' +
      '<div class="field"><label class="label" for="st-q">Номер авто або VIN (необовʼязково)</label>' +
      '<div class="row" style="gap:8px"><input class="input" id="st-q" placeholder="АА1234ВВ або VIN" style="flex:1;min-width:0" autocomplete="off">' +
      '<button class="btn btn-ghost" type="button" id="st-find"><i class="ti ti-search"></i>Знайти дату</button></div>' +
      '<div class="text-xs text-muted" id="st-qmsg" style="margin-top:6px">Підставимо дату останньої реєстрації з відкритих даних МВС.</div></div>' +
      '<div class="field-row">' +
      '<div class="field"><label class="label" for="st-reg">Дата реєстрації авто на вас</label><input class="input" id="st-reg" type="date"></div>' +
      '<div class="field"><label class="label" for="st-sale">Дата продажу</label><input class="input" id="st-sale" type="date"></div></div>' +
      '<div class="field-row">' +
      '<div class="field"><label class="label" for="st-order">Який це продаж за рік</label><select class="input" id="st-order"><option value="1">Перший</option><option value="2">Другий</option><option value="3">Третій і далі</option></select></div>' +
      '<div class="field"><label class="label" for="st-price">Ціна продажу, грн</label><input class="input" id="st-price" type="number" min="0" placeholder="Напр. 500000"></div></div>' +
      '<div class="field"><label class="label" for="st-market">Ринкова вартість, грн (якщо знаєте)</label><input class="input" id="st-market" type="number" min="0" placeholder="Якщо ціна нижча за ринкову, податок рахують від ринкової"></div>' +
      '<label class="text-sm" style="display:flex;gap:8px;align-items:center;margin:.25rem 0"><input type="checkbox" id="st-inh">Авто отримане у спадщину</label>' +
      '<label class="text-sm" style="display:flex;gap:8px;align-items:center;margin:.25rem 0 .75rem"><input type="checkbox" id="st-mil">Я військовослужбовець (військовий збір 1,5%)</label>' +
      '<button class="btn btn-primary" type="button" id="st-go" style="width:100%"><i class="ti ti-calculator"></i>Розрахувати</button>' +
      '</div><div id="st-out" style="margin-top:12px"></div>';
    $('st-sale').value = today() < START ? START : today();
    $('st-find').onclick = lookup;
    $('st-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') lookup(); });
    $('st-go').onclick = calc;
    ['st-reg', 'st-sale', 'st-order', 'st-inh', 'st-mil'].forEach((id) => $(id).addEventListener('change', () => { if ($('st-out').innerHTML) calc(); }));
    const q = new URLSearchParams(location.search).get('q');
    if (q) { $('st-q').value = q; lookup(); }
  }
  window.SaleTax = { mount, calc, go: (to) => track('sale_tax_cta', { to }) };
})();
