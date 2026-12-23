/* =========================================================
   assets/js/config.js
   Підключати ПЕРШИМ на кожній сторінці:
   <script src="/assets/js/config.js"></script>
   <script src="/assets/js/db.js"></script>

   Anon-ключ публічний за задумом — доступ до даних
   визначають політики RLS у базі, а не секретність ключа.
   ========================================================= */

const SUPABASE_URL  = 'https://ecdfpqhbaqjqurzedunh.supabase.co';
const SUPABASE_ANON = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVjZGZwcWhiYXFqcXVyemVkdW5oIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzkyNzU3NTIsImV4cCI6MjA5NDg1MTc1Mn0.t0ry-slbPVwVHmF1KLzWX6EDonWBMC2Uu3KUobH8oFY';
const CHECKOUT_FN   = SUPABASE_URL + '/functions/v1/wayforpay-checkout';

/* ---------- Завантаження SDK ---------- */
(function loadSupabase(){
  const s = document.createElement('script');
  s.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js';
  s.onload = () => {
    window.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON);
    window.dispatchEvent(new Event('supabase-ready'));
  };
  s.onerror = () => {
    document.body?.insertAdjacentHTML('afterbegin',
      '<div style="background:#F1654B;color:#fff;padding:12px;text-align:center;font-size:14px">' +
      'Не вдалося підключитись до сервера. Перевірте інтернет і оновіть сторінку.</div>');
  };
  document.head.appendChild(s);
})();

window.sbReady = () => new Promise(res => {
  if (window.sb) return res(window.sb);
  window.addEventListener('supabase-ready', () => res(window.sb), { once:true });
});

/* ---------- Довідники ---------- */
const REGIONS = ['Вінницька','Волинська','Дніпропетровська','Донецька','Житомирська','Закарпатська','Запорізька','Івано-Франківська','Київська','Кіровоградська','Луганська','Львівська','Миколаївська','Одеська','Полтавська','Рівненська','Сумська','Тернопільська','Харківська','Херсонська','Хмельницька','Черкаська','Чернівецька','Чернігівська','м. Київ'];
const SLUGS   = ['vinnytska','volynska','dnipropetrovska','donetska','zhytomyrska','zakarpatska','zaporizka','ivano-frankivska','kyivska','kirovohradska','luhanska','lvivska','mykolaivska','odeska','poltavska','rivnenska','sumska','ternopilska','kharkivska','khersonska','khmelnytska','cherkaska','chernivetska','chernihivska','kyiv'];

const SERVICES = [
  { id:'customs',  name:'Розмитнення авто',        icon:'🚗', desc:'Авто з-за кордону' },
  { id:'usa',      name:'Авто зі США',             icon:'🇺🇸', desc:'Аукціони Copart / IAAI' },
  { id:'eval',     name:'Оцінка авто',             icon:'📄', desc:'Для банку або продажу' },
  { id:'contract', name:'Договір купівлі-продажу', icon:'✍️', desc:'Оформлення угоди' },
  { id:'clearing', name:'Митне оформлення',        icon:'🏛️', desc:'Вантажі та товари' },
  { id:'consult',  name:'Консультація',            icon:'💬', desc:'Питання та поради' }
];
const SERVICE_NAMES = SERVICES.map(s => s.name);

const URGENCIES = ['Терміново (сьогодні)','Найближчі 2–3 дні','Цього тижня','Не поспішаю'];

/* Ціни в одному місці. Річна = 12 місяців мінус 20%.
   Ті самі числа стоять в оферті та в edge-функції — при зміні
   правити всі три, інакше еквайр побачить розбіжність. */
const PLANS = {
  free:     { label:'Безкоштовний', month:0,   year:0,    emoji:'🆓', desc:'Профіль у каталозі, до 5 заявок на місяць' },
  standard: { label:'Стандарт',     month:299, year:2870, emoji:'⚡', desc:'Вся Україна, до 30 заявок на місяць' },
  pro:      { label:'Про',          month:599, year:5750, emoji:'🏆', desc:'Без ліміту заявок, вища позиція в списку' },
  premium:  { label:'Преміум',      month:999, year:9590, emoji:'💎', desc:'Перша позиція в каталозі, банер на головній' }
};
const PLAN_RANK = { premium:0, pro:1, standard:2, free:3 };
// Що дає тариф — окремо для брокера й перевізника (ціни спільні, див. PLANS і wayforpay-checkout)
const PLAN_PERKS = {
  broker: {
    free:     ['Профіль у каталозі брокерів', 'До 5 заявок клієнтів на місяць'],
    standard: ['Показ по всій Україні', 'До 30 заявок клієнтів на місяць'],
    pro:      ['Без ліміту заявок', 'Вища позиція в каталозі'],
    premium:  ['Перша позиція в каталозі', 'Банер на головній']
  },
  carrier: {
    free:     ['Профіль і перевірка за ЄДРПОУ', '5 відгуків на вантажі на місяць'],
    standard: ['Без ліміту відгуків на вантажі', 'Позначка платного перевізника у ставках'],
    pro:      ['Без ліміту відгуків на вантажі', 'Вища позиція у ставках і каталозі перевізників'],
    premium:  ['Без ліміту відгуків на вантажі', 'Перша позиція у ставках і каталозі перевізників']
  }
};

const REQUEST_STATUS = {
  new:      { label:'Нова',       color:'var(--blue)'  },
  accepted: { label:'В роботі',   color:'var(--amber)' },
  done:     { label:'Завершена',  color:'var(--green)' },
  declined: { label:'Відхилена',  color:'var(--red)'   }
};

const REVIEW_STATUS = {
  pending:   { label:'На модерації' },
  published: { label:'Опублікований' },
  rejected:  { label:'Відхилений' }
};

const CONTACTS = {
  email: 'custom@forwardcarua.com',
  phone: '+380981722342',
  phoneLabel: '+38 098 172 23 42',
  telegram: 'Dimakrykun95',
  company: 'ТОВ «ФОРВАРД КАР ЮА»',
  edrpou: '45002097',
  address: '45400, Волинська обл., м. Нововолинськ, вул. Святого Володимира, 23, офіс 1',
  hours: 'Пн–Пт 9:00–18:00, Сб 10:00–15:00'
};

/* ---------- Хелпери ---------- */
function esc(v){
  return String(v ?? '').replace(/[&<>"']/g, c =>
    ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function initials(n){
  // «ТОВ "Митний Партнер"» → «МП»: пропускаємо організаційно-правову форму та лапки
  const FORMS = /^(тов|пп|фоп|прат|пат|ат|дп|кп|тдв|ltd|llc)$/i;
  const w = String(n || '').replace(/[«»"'„“”()]/g, ' ').trim().split(/\s+/)
    .filter(x => x && /\p{L}|\p{N}/u.test(x) && !FORMS.test(x.replace(/\./g, '')));
  if (!w.length) return '?';
  if (w.length === 1) return (w[0].match(/[\p{L}\p{N}]/gu) || ['?']).slice(0, 2).join('').toUpperCase();
  return w.map(x => x.match(/[\p{L}\p{N}]/u)[0]).join('').slice(0, 2).toUpperCase();
}
/** Назва як у документах: «VITALII MELNIK» / «МИТНИЙ ПАРТНЕР» → «Vitalii Melnik» / «Митний Партнер»; ТОВ, ФОП тощо лишаються великими */
function prettyName(n){
  const s = String(n ?? '').trim().replace(/\s+/g, ' ');
  const letters = s.replace(/[^\p{L}]/gu, '');
  if (letters.length < 4 || letters !== letters.toUpperCase()) return s;   // уже звичайний регістр — не чіпаємо
  const KEEP = /^(ТОВ|ФОП|ПП|ПРАТ|ПАТ|АТ|ДП|КП|ТДВ|LTD|LLC|UA|ЄС|EU|ЮА)$/;
  return s.split(' ').map(w => KEEP.test(w.replace(/[«»"'.,]/g, '')) ? w : w.toLowerCase().replace(/(^|[«"'(\-])(\p{L})/gu, (m, a, c) => a + c.toUpperCase())).join(' ');
}
/** Місце: «м. КИЇВ» + «м. Київ» → «Київ»; «Ірпінь» + «Київська» → «Ірпінь, Київська обл.» */
function placeText(b){
  const city = prettyName(String(b && b.city || '').replace(/^\s*(м|смт|с|сел)\.\s*/i, '')).trim();
  let reg = String(b && b.region || '').trim();
  if (/^м\.?\s/i.test(reg)) reg = '';                         // «м. Київ» — місто-регіон, окремо не пишемо
  else if (reg && !/обл/.test(reg)) reg += ' обл.';
  if (!city && /^м\.?\s/i.test(String(b && b.region || ''))) return String(b.region).replace(/^м\.?\s*/i, '');
  return [city, reg].filter(Boolean).join(', ') || 'Україна';
}
/** Найнижча ціна послуг брокера, грн (або null) */
function priceFrom(b){
  const p = (b && b.broker_services || []).map(s => Number(s.price_from)).filter(x => x > 0);
  return p.length ? Math.min(...p) : null;
}
/** Вміст аватарки: логотип (платні тарифи) або ініціали */
function avatarInner(b){
  const paid = b && b.plan && b.plan !== 'free' && (!b.plan_expires_at || new Date(b.plan_expires_at) > new Date());
  // якщо логотип не завантажився — показуємо ініціали, а не порожній кружок
  if (paid && b.logo_url) return '<img src="' + esc(b.logo_url) + '" alt="' + esc(b.name || '') + '" loading="lazy" onerror="this.replaceWith(document.createTextNode(\'' + esc(initials(b.name)).replace(/'/g, '') + '\'))">';
  return esc(initials(b && b.name));
}
/** Безпечне посилання на сайт брокера */
function siteHref(u){ u = String(u || '').trim(); return /^https?:\/\//i.test(u) ? u : (u ? 'https://' + u : ''); }
function siteLabel(u){ return String(u || '').replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, ''); }
function planLabel(p){ return (PLANS[p] || PLANS.free).label; }
function planEmoji(p){ return (PLANS[p] || PLANS.free).emoji; }
function regionSlug(region){ const i = REGIONS.indexOf(region); return i < 0 ? null : SLUGS[i]; }
function slugRegion(slug){ const i = SLUGS.indexOf(slug); return i < 0 ? null : REGIONS[i]; }

function plural(n, one, few, many){
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}
// Час сервера: годинник на комп'ютері може бути збитий (неправильний часовий пояс тощо).
// Беремо заголовок Date з відповіді нашого сайту й рахуємо поправку; serverNow() — «зараз» без похибки годинника.
let __srvOff = 0, __srvSync = null;
function syncServerTime(){
  if (!__srvSync) __srvSync = fetch('/robots.txt', { method: 'HEAD', cache: 'no-store' }).then(r => {
    const d = Date.parse(r.headers.get('date') || ''); if (d) { const off = d + 500 - Date.now(); if (Math.abs(off) > 60e3) __srvOff = off; }
  }).catch(() => {});
  return __srvSync;
}
function serverNow(){ return Date.now() + __srvOff; }
syncServerTime();
function timeAgo(iso){
  if (!iso) return '';
  const d = (serverNow() - new Date(iso)) / 1000;
  if (d < 60)    return 'щойно';
  if (d < 3600)  return Math.floor(d/60) + ' хв тому';
  if (d < 86400) return Math.floor(d/3600) + ' год тому';
  if (d < 2592000) return Math.floor(d/86400) + ' ' + plural(Math.floor(d/86400),'день','дні','днів') + ' тому';
  return new Date(iso).toLocaleDateString('uk-UA');
}
function fmtDate(iso){ return iso ? new Date(iso).toLocaleDateString('uk-UA') : '—'; }
function fmtMoney(n){ return Number(n || 0).toLocaleString('uk-UA') + ' грн'; }

function telHref(p){ return 'tel:' + String(p || '').replace(/[^\d+]/g, ''); }
function tgHref(t){  return 'https://t.me/' + String(t || '').replace(/^@/,'').replace(/[^A-Za-z0-9_]/g,''); }
function waHref(p){  return 'https://wa.me/' + String(p || '').replace(/\D/g,''); }
function normalizePhone(p){ return String(p || '').replace(/\D/g,''); }
function isValidPhone(p){ return normalizePhone(p).length >= 9; }
function isValidEmail(e){ return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(e || '').trim()); }

/* ---------- Тост ---------- */
function showToast(msg, type = 'success'){
  let t = document.getElementById('app-toast');
  if (!t){
    t = document.createElement('div');
    t.id = 'app-toast';
    t.className = 'toast';
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.className = 'toast show' + (type === 'error' ? ' toast-error' : '');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 4000);
}

/* ---------- Аналітика ---------- */
// Мітки конверсій Google Ads (Цілі → Конверсії → дія → «Налаштування тегу» → send_to «AW-18171698074/<мітка>»).
// Порожня мітка — подія все одно йде в Google як звичайна подія.
const ADS_ID = 'AW-18171698074';
const ADS_CONVERSIONS = { sign_up: 'YyTkCMyO8rMdEJq3-NhD', rmpd_submit: 'c5D6CM-O8rMdEJq3-NhD', sent_submit: 'c5D6CM-O8rMdEJq3-NhD', deleg_submit: 'c5D6CM-O8rMdEJq3-NhD', cmr_create: 'c5D6CM-O8rMdEJq3-NhD', tg_lead: 'c5D6CM-O8rMdEJq3-NhD', doc_lead: 'c5D6CM-O8rMdEJq3-NhD',
  // «Покупка»: оплата звіту карткою (purchase на /zvit-avto, /zvit) і з балансу кабінету (vehicle_check, company_check)
  purchase: 'alJJCILQybEcEJq3-NhD', vehicle_check: 'alJJCILQybEcEJq3-NhD', company_check: 'alJJCILQybEcEJq3-NhD' };
// Розширені конверсії Google Ads: email покупця запамʼятовуємо перед переходом на оплату (на 2 год),
// на сторінці звіту передаємо в gtag('set','user_data') — Google хешує його сам (SHA-256) і не бачить адреси
function adsUserData(email){ try{ if (email) localStorage.setItem('adsEm', JSON.stringify({ e: String(email).trim().toLowerCase(), at: Date.now() })); }catch(e){} }
function adsEmail(){ try{ const x = JSON.parse(localStorage.getItem('adsEm') || 'null'); if (x && Date.now() - x.at < 7200e3) return x.e; localStorage.removeItem('adsEm'); }catch(e){} return null; }
function track(event, params = {}){
  if (typeof gtag !== 'function') return;
  gtag('event', event, params);
  const label = ADS_CONVERSIONS[event];
  if (label && !params.test && !params.repeat){ const em = adsEmail(); if (em) gtag('set', 'user_data', { email: em }); }
  // repeat — безкоштовний повторний перегляд, не покупка; transaction_id прибирає дублі при повторному відкритті звіту
  if (label && !params.test && !params.repeat) gtag('event', 'conversion', { send_to: ADS_ID + '/' + label, value: Number(params.value) || 1, currency: 'UAH', transaction_id: params.id || params.transaction_id || undefined });
}

// Розширені конверсії Google Ads: email/телефон із будь-якої форми перед конверсією (Google хешує сам)
document.addEventListener('submit',function(e){try{var f=e.target,em=f.querySelector('input[type=email]'),ph=f.querySelector('input[type=tel],input[name*=phone]'),d={};if(em&&/@/.test(em.value))d.email=em.value.trim().toLowerCase();if(ph){var n=ph.value.replace(/\D/g,'');if(n.length===10&&n[0]==='0')n='38'+n;if(n.length>=11)d.phone_number='+'+n;}if(d.email||d.phone_number)(typeof gtag==='function')&&gtag('set','user_data',d);}catch(x){}},true);

// iOS-застосунок НомерОК (Capacitor): цифрові покупки — лише через App Store, тож ховаємо оплату карткою й поповнення балансу
(function(){ try{ if (window.Capacitor && Capacitor.getPlatform && Capacitor.getPlatform() === 'ios'){
  document.documentElement.classList.add('ios-app');
  var st = document.createElement('style');
  st.textContent = '.ios-app #ccCard,.ios-app .web-only,.ios-app [onclick*="payCard"],.ios-app [onclick*="topup"],.ios-app [onclick*="expertPay"],.ios-app [onclick*="buyPack"],.ios-app [onclick*="CompanyCheck.open"]{display:none!important}';
  st.textContent += 'html,body{overflow-x:hidden;max-width:100%;-webkit-text-size-adjust:100%}';
  // застосунок — лише перевірки: без меню й підвалу сайту, без переходів на розмитнення/каталог
  st.textContent += '.ios-app nav.nav,.ios-app footer.footer,.ios-app .vc-next,.ios-app .ios-hide{display:none!important}' +
    '.ios-appbar{position:fixed;top:0;left:0;right:0;z-index:1000;display:flex;align-items:center;justify-content:space-between;gap:8px;background:#0F2942;color:#fff;padding:calc(env(safe-area-inset-top) + 8px) 12px 8px}' +
    '.ios-appbar a,.ios-appbar button{color:#fff;background:none;border:0;font:inherit;font-size:16px;font-weight:600;text-decoration:none;display:flex;align-items:center;gap:4px;padding:6px 4px}' +
    '.ios-appbar b span{color:#F59E0B}';
  // сторінки поза /app (звіт, сторінка авто, перевізник, компанія): своя панель «Назад» / «НомерОК»
  var APP_RE = /^\/(app|zvit-avto|zvit|avto\/|perevizhnyk\/|c\/)/;
  if (!/^\/app(\.html)?$/.test(location.pathname)){
    document.documentElement.classList.add('ios-sub');
    var bar = function(){ if (document.querySelector('.ios-appbar')) return;
      var d = document.createElement('div'); d.className = 'ios-appbar no-print';
      d.innerHTML = '<button type="button" id="iosBack" aria-label="Назад">‹ Назад</button><b>Номер<span>ОК</span></b><a href="/app" aria-label="На головну">Головна</a>';
      document.body.appendChild(d);
      document.getElementById('iosBack').onclick = function(){ var r = document.referrer || ''; if (history.length > 1 && r.indexOf(location.origin) === 0) history.back(); else location.href = '/app'; };
    };
    if (document.body) bar(); else document.addEventListener('DOMContentLoaded', bar);
  }
  // посилання на інші розділи сайту не відкриваємо всередині застосунку — лише в Safari
  document.addEventListener('click', function(e){
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null; if (!a) return;
    var h = a.getAttribute('href') || ''; if (!h || h.charAt(0) === '#' || /^(javascript|mailto|tel|sms):/i.test(h)) return;
    var u; try{ u = new URL(h, location.href); }catch(x){ return; }
    if (u.origin !== location.origin) return;            // зовнішні сайти — як і були (target=_blank → Safari)
    if (u.pathname === '/' || u.pathname === '') { e.preventDefault(); location.href = '/app'; return; }
    if (APP_RE.test(u.pathname)) return;
    e.preventDefault(); window.open(u.href, '_blank');
  }, true);
  (document.head || document.documentElement).appendChild(st);
  // застосунок: без масштабування (жест і автозум на полях)
  try{ var vp = document.querySelector('meta[name=viewport]'); if (vp) vp.setAttribute('content','width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover'); }catch(e){}
  // тап по сповіщенню про авто → відкриваємо перевірку цього авто
  try{ var PN = Capacitor.Plugins.PushNotifications; if (PN) PN.addListener('pushNotificationActionPerformed', function(a){ var u = a && a.notification && a.notification.data && a.notification.data.url; if (u && /^https:\/\/forwardcarua\.com\//.test(u)){ var m = u.match(/\/perevirka-avto\?q=([^&#]+)/); location.href = m ? '/app?q=' + m[1] : u; } }); }catch(e){}
} }catch(e){} })();

// Збереження файлу (PDF, vCard, PNG): на сайті — звичайне завантаження; у iOS-застосунку WKWebView не вміє
// завантажувати blob, тому пишемо файл у кеш (Filesystem) і відкриваємо меню «Поділитися» (Зберегти у Файли, Telegram, друк)
window.saveFile = async function(blob, name){
  var P = window.Capacitor && Capacitor.isNativePlatform && Capacitor.isNativePlatform() && Capacitor.Plugins;
  if (P && P.Filesystem && P.Share){
    var b64 = await new Promise(function(ok, no){ var fr = new FileReader(); fr.onload = function(){ ok(String(fr.result).split(',')[1]); }; fr.onerror = no; fr.readAsDataURL(blob); });
    var w = await P.Filesystem.writeFile({ path: name, data: b64, directory: 'CACHE' });
    try{ await P.Share.share({ title: name, files: [w.uri] }); }catch(e){ if (!/cancel/i.test(String(e && (e.message || e)))) throw e; }
    return;
  }
  var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(function(){ URL.revokeObjectURL(a.href); }, 30000);
};
