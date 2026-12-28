/* =========================================================
   إدارة المال — sms.js
   قراءة رسائل البنك (SMS) وتحويلها إلى مصروفات مع التصنيف التلقائي.
   دوال نصية فقط: لا تخزّن شيئًا ولا ترسل شيئًا.
   ========================================================= */
'use strict';

const BankSms = (() => {
  const NUM = '\\d[\\d,]*(?:\\.\\d+)?';
  const CUR = '(?:sar\\b|sr\\b|s\\.r\\.?|ر\\.? ?س\\.?|ريال|\\u20C1)';
  const FOREIGN = /(?:^|[^a-z])(usd|eur|gbp|aed|kwd|bhd|qar|omr|egp|try|jod|inr|cny|jpy)(?![a-z])|دولار|يورو|درهم|دينار|جنيه/;

  /** حذف رموز الاتجاه والتطويل وتوحيد الأرقام مع إبقاء الأسطر */
  function clean(text) {
    return String(text ?? '')
      .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\u0640\u064B-\u0652]/g, '')
      .replace(/\r\n?/g, '\n')
      .replace(/\u00A0/g, ' ')
      .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
      .replace(/٫/g, '.')
      .replace(/[٬،]/g, ',');
  }

  /** توحيد الحروف للمقارنة. حرف مقابل حرف، فتبقى المواضع مطابقة للنص الأصلي */
  function norm(text) {
    return text.replace(/[A-Z]/g, (c) => c.toLowerCase())
      .replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
  }

  const RX = {
    otp: /رمز (?:التحقق|التفعيل|الدخول|المرور|مؤقت|سري)|كود التحقق|otp|verification code|one.?time/,
    declined: /مرفوض|تم رفض|رفض العمليه|لم تتم|لم تنجح|غير كاف|غير ناجح|فشل|declined|insufficient|rejected|failed/,
    incoming: /ايداع|وارده|حواله وارد|استرداد|استرجاع|عمليه عكسيه|عكس عمليه|اضافه مبلغ|راتب|refund|reversal|reversed|deposit|credited|incoming|salary/,
    reminder: /مستحق|تذكير|يستحق|payment due|reminder/,
    atm: /سحب (?:نقدي|صراف|من صراف|من الصراف|اجهزه|مبلغ)|صراف الي|سحب:|atm|cash withdrawal/,
    debit: /شراء|مشتريات|تم خصم|خصم مبلغ|خصم من|عمليه خصم|سحب|حواله|تحويل|سداد|دفع|مدفوعات|رسوم|purchase|\bpos\b|withdraw|\bpaid\b|payment|debit|transfer|spent|\bfees?\b/,
  };

  /* ---------- المبلغ ---------- */
  function findAmount(n) {
    const re = new RegExp(`${CUR}[ \\t]*:?[ \\t]*(${NUM})|(${NUM})[ \\t]*${CUR}`, 'g');
    const found = [];
    let m;
    let prevEnd = 0;
    while ((m = re.exec(n))) {
      const value = parseFloat((m[1] || m[2]).replace(/,/g, ''));
      const lineStart = n.lastIndexOf('\n', m.index - 1) + 1;
      const before = n.slice(Math.max(prevEnd, lineStart, m.index - 40), m.index);
      prevEnd = re.lastIndex;
      if (!(value > 0)) continue;
      if (/رصيد|متبقي|متاح|balance|available|سعر الصرف|الحد/.test(before)) continue;
      let score = 1;
      if (/اجمالي|total/.test(before)) score = 4;
      else if (/مبلغ|amount/.test(before)) score = 3;
      else if (/رسوم|ضريبه|fee|vat/.test(before)) score = 0;
      found.push({ value, score });
    }
    if (found.length) {
      const best = Math.max(...found.map((f) => f.score));
      return { amount: Math.round(found.find((f) => f.score === best).value * 100) / 100 };
    }
    if (FOREIGN.test(n)) return { error: 'foreign' };
    const plain = n.match(new RegExp(`(?:مبلغ|amount)[^\\d\\n]{0,6}(${NUM})`));
    const value = plain ? parseFloat(plain[1].replace(/,/g, '')) : 0;
    return value > 0 ? { amount: Math.round(value * 100) / 100 } : { error: 'noAmount' };
  }

  /* ---------- المتجر ---------- */
  function findMerchant(raw, n) {
    const patterns = [
      /(?:^|[\s,;])(?:لدي|اسم التاجر|التاجر|المتجر|المفوتر|الجهه|merchant|biller)[ \t]*[:\-]?[ \t]*([^\n]+)/,
      /(?:^|[\s,;])at[ \t]*:?[ \t]*([^\n]+)/,
      /(?:^|[\s,;])(?:من|في|from)[ \t]*:?[ \t]*([a-z][^\n]*)/,
      /(?:^|[\s,;])(?:المستفيد|الي|beneficiary|to)[ \t]*:?[ \t]*([^\d\s*x][^\n]*)/,
    ];
    for (const re of patterns) {
      const m = n.match(re);
      if (!m) continue;
      const start = m.index + m[0].length - m[1].length;
      const stop = m[1].search(/[\s,;](?:في|بتاريخ|بطاقه|ببطاقه|البطاقه|بمبلغ|مبلغ|رصيد|الرصيد|الساعه|من|عبر|on|from|card|using|balance|via|for)(?=[\s:]|$)|[\s,]\d{1,4}[-/]\d{1,2}[-/]/);
      const name = raw.slice(start, start + (stop > 0 ? stop : m[1].length)).replace(/\s+/g, ' ').replace(/^[\s:*\-]+|[\s.,;:*\-]+$/g, '');
      if (name.length >= 2 && !/^[\d*x]+$/i.test(name)) return name.slice(0, 60);
    }
    return '';
  }

  /* ---------- التاريخ والوقت ---------- */
  const pad = (v) => String(v).padStart(2, '0');

  function validIso(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return '';
    const dt = new Date(y, m - 1, d);
    return dt.getMonth() === m - 1 && dt.getDate() === d ? `${y}-${pad(m)}-${pad(d)}` : '';
  }

  /** البنوك تكتب التاريخ بترتيبات مختلفة (26-1-5 أو 5/1/26)، فنختار الأقرب لتاريخ وصول الرسالة */
  function findDate(n, ref) {
    const m = n.match(/(?:^|[^\d])(\d{1,4})[-/](\d{1,2})[-/](\d{1,4})(?!\d)/);
    if (!m) return '';
    const [a, b, c] = [m[1], m[2], m[3]].map(Number);
    const full = (y) => (y < 100 ? 2000 + y : y);
    const options = m[1].length === 4 ? [validIso(a, b, c)]
      : m[3].length === 4 ? [validIso(c, b, a), validIso(c, a, b)]
        : [validIso(full(a), b, c), validIso(full(c), b, a)];
    const day = (iso) => new Date(`${iso}T12:00:00`).getTime();
    return options.filter((o) => o && o <= ref).sort((x, y) => day(y) - day(x))[0] || '';
  }

  function findTime(n) {
    const m = n.match(/(?:^|[^\d:])(\d{1,2}):(\d{2})(?::\d{2})?[ \t]*(am|pm|ص|م)?(?![\d\u0600-\u06FFa-z])/);
    if (!m || +m[1] > 23 || +m[2] > 59) return { time: '', sure: false };
    let h = +m[1];
    // بعض البنوك تكتب 05:52 للمساء بدون ص/م، فلا يُعتمد عليها وحدها
    const sure = !!m[3] || h === 0 || h > 12;
    if ((m[3] === 'pm' || m[3] === 'م') && h < 12) h += 12;
    if ((m[3] === 'am' || m[3] === 'ص') && h === 12) h = 0;
    return { time: `${pad(h)}:${m[2]}`, sure };
  }

  /* ---------- الحساب ---------- */
  function accountCheck(n, accounts) {
    if (!accounts.length) return 'ok';
    const has = (d) => new RegExp(`(?:^|\\D)${d}(?!\\d)`).test(n);
    const onlyTarget = (d) => {
      const rest = n.replace(new RegExp(`(?:الي|to)[^\\d\\n]{0,14}${d}(?!\\d)`, 'g'), ' ');
      return !new RegExp(`(?:^|\\D)${d}(?!\\d)`).test(rest);
    };
    const mine = accounts.filter(has);
    if (mine.length) return mine.every(onlyTarget) ? 'incoming' : 'ok';
    const masked = /(?:\*{1,}|x{2,}|بطاقه|حساب|card|account|a\/c)[^\d\n]{0,14}\d{3,6}(?!\d)|(?:^|\n)[ \t]*من[ \t]*:?[ \t]*\d{3,6}(?!\d)/.test(n);
    return masked ? 'otherAccount' : 'ok';
  }

  /* ---------- التصنيف ---------- */
  // الترتيب مهم: الأدق أولًا. الكلمات بعد توحيد الحروف (ة ← ه، أ ← ا).
  const RULES = [
    ['fuel', ['petrol', 'fuel', 'gas station', 'aldrees', 'al drees', 'petromin', 'naft', 'sasco', 'aramco', 'adnoc', 'liter', 'wafi energy', 'shell ', 'بنزين', 'محطه', 'محروقات', 'وقود', 'الدريس', 'نفط', 'ساسكو', 'بترومين', 'ارامكو']],
    ['coffee', ['coffee', 'cafe', 'caffe', 'roast', 'espresso', 'starbucks', 'barns', 'barn s', 'dunkin', 'tim horton', 'half million', 'dose', 'java time', 'costa', 'قهوه', 'كوفي', 'كافيه', 'مقهي', 'محمصه', 'بارنز', 'ستاربكس', 'دانكن', 'نصف مليون']],
    ['transport', ['uber', 'careem', 'bolt', 'jeeny', 'kaiian', 'taxi', 'parking', 'mawaqif', 'mawgif', 'saptco', 'railway', 'metro', 'saudia', 'saudi airlines', 'flynas', 'flyadeal', 'car wash', 'rent a car', 'theeb', 'اوبر', 'كريم', 'جيني', 'مواقف', 'تاكسي', 'سابتكو', 'قطار', 'الخطوط', 'طيران', 'مغسله سيارات', 'تاجير سيارات']],
    ['health', ['pharmac', 'nahdi', 'al dawaa', 'aldawaa', 'whites', 'hospital', 'clinic', 'medical', 'dental', 'optic', 'صيدلي', 'النهدي', 'الدواء', 'مستشفي', 'عياده', 'مستوصف', 'طبي', 'اسنان', 'بصريات']],
    ['food', ['restaurant', 'resturant', 'rest.', 'burger', 'pizza', 'shawarma', 'shawerma', 'broast', 'grill', 'kitchen', 'kfc', 'mcdonald', 'albaik', 'al baik', 'kudu', 'herfy', 'hardee', 'subway', 'domino', 'maestro', 'little caesar', 'hungerstation', 'hunger station', 'jahez', 'keeta', 'mrsool', 'toyou', 'the chefz', 'ninja', 'bakery', 'bakeries', 'aghdhiya', 'aghthiya', 'aghziya', 'اغذيه', 'sweets', 'juice', 'buffet', 'food', 'مطعم', 'مطاعم', 'مطبخ', 'مندي', 'بخاري', 'شاورما', 'برجر', 'بيتزا', 'بروست', 'مشويات', 'البيك', 'كودو', 'هرفي', 'هنقرستيشن', 'جاهز', 'مرسول', 'كيتا', 'مخبز', 'مخابز', 'حلويات', 'عصير', 'عصائر', 'بوفيه', 'فطائر']],
    ['home', ['panda', 'danube', 'tamimi', 'othaim', 'lulu', 'carrefour', 'farm superstore', 'farm ', 'bindawood', 'nesto', 'spinneys', 'supermarket', 'super market', 'hypermarket', 'hyper', 'grocery', 'baqala', 'market', 'mini mart', 'ikea', 'saco', 'home box', 'home centre', 'abyat', 'بنده', 'الدانوب', 'التميمي', 'العثيم', 'لولو', 'كارفور', 'المزرعه', 'بن داود', 'نستو', 'بقاله', 'تموينات', 'سوبرماركت', 'سوبر ماركت', 'ماركت', 'اسواق', 'خضار', 'ملحمه', 'ايكيا', 'ساكو', 'ابيات', 'مغسله']],
    ['clothes', ['zara', 'h&m', 'h & m', 'max fashion', 'centrepoint', 'redtag', 'red tag', 'namshi', 'shein', 'splash', 'nike', 'adidas', 'sun and sand', 'fashion', 'shoes', 'tailor', 'thobe', 'ملابس', 'ازياء', 'احذيه', 'خياط', 'عبايات', 'ثوب', 'شي ان', 'نمشي']],
    ['tech', ['jarir', 'extra stores', 'extra ', 'apple.com', 'apple com', 'itunes', 'google', 'microsoft', 'openai', 'anthropic', 'stc', 'mobily', 'zain', 'salam', 'virgin mobile', 'lebara', 'telecom', 'mobile', 'computer', 'جرير', 'اكسترا', 'موبايلي', 'زين', 'اتصالات', 'جوالات', 'الكترونيات']],
    ['fun', ['cinema', 'vox', 'muvi', 'amc ', 'netflix', 'shahid', 'spotify', 'youtube', 'playstation', 'sony', 'steam', 'xbox', 'nintendo', 'webook', 'gym', 'fitness', 'سينما', 'ترفيه', 'العاب', 'ملاهي', 'شاهد', 'نادي']],
    ['shopping', ['amazon', 'noon', 'aliexpress', 'temu', 'trendyol', 'salla', 'zid', 'tamara', 'tabby', 'mall', 'gift', 'perfume', 'امازون', 'نون', 'تمارا', 'تابي', 'عطور', 'هدايا', 'ابو ريالين']],
  ];

  /** الكلمات الإنجليزية تُطابق من بداية الكلمة حتى لا تلتقط cafe داخل كلمة أخرى */
  function hasWord(name, word) {
    let i = name.indexOf(word);
    while (i !== -1) {
      const latin = /^[a-z]/.test(word);
      const prev = i ? name[i - 1] : ' ';
      const next = name[i + word.length] || ' ';
      const startOk = latin ? !/[a-z]/.test(prev) : (!/[\u0600-\u06FF]/.test(prev) || /(?:^|\s)ال$/.test(name.slice(0, i)));
      const endOk = word.trim().length > 4 || !/[a-z\u0600-\u06FF]/.test(next);
      if (startOk && endOk) return true;
      i = name.indexOf(word, i + 1);
    }
    return false;
  }

  function merchantKey(name) {
    return norm(clean(name)).replace(/['’`]/g, '').replace(/[^a-z\u0600-\u06FF]+/g, ' ').trim().slice(0, 60);
  }

  /** يعيد معرّف التصنيف، أو نصًا فارغًا إذا لم يُعرف */
  function categorize(merchant, learned = {}) {
    const key = merchantKey(merchant);
    if (!key) return '';
    if (Object.prototype.hasOwnProperty.call(learned, key)) return learned[key];
    const name = `${norm(clean(merchant)).replace(/['’`]/g, '').replace(/[_*/\\|-]+/g, ' ')} `;
    const rule = RULES.find(([, words]) => words.some((w) => hasWord(name, w)));
    return rule ? rule[0] : '';
  }

  /* ---------- تقسيم النص إلى رسائل ---------- */
  /** سطر الفاصل الذي يضيفه الاختصار: @@ 2026-12-28T14:03:00+03:00 */
  function split(text) {
    const src = clean(text).trim();
    if (!src) return [];
    if (/^@@/m.test(src)) {
      return src.split(/^@@/m).map((chunk, i) => {
        if (i === 0) return { received: '', body: chunk.trim() };
        const nl = chunk.indexOf('\n');
        return { received: (nl < 0 ? chunk : chunk.slice(0, nl)).trim(), body: nl < 0 ? '' : chunk.slice(nl + 1).trim() };
      }).filter((x) => x.body);
    }
    // لصق يدوي: رسائل يفصل بينها سطر فارغ. الجزء الذي لا يبدو عملية يتبع ما قبله
    const out = [];
    src.split(/\n[ \t]*\n+/).forEach((block) => {
      const n = norm(block);
      const starts = (RX.debit.test(n) || RX.incoming.test(n) || RX.otp.test(n)) && (!findAmount(n).error || findAmount(n).error === 'foreign' || RX.otp.test(n));
      if (starts || !out.length) out.push({ received: '', body: block.trim() });
      else out[out.length - 1].body += `\n${block.trim()}`;
    });
    return out;
  }

  function hash(str) {
    let a = 5381;
    let b = 52711;
    for (let i = 0; i < str.length; i += 1) {
      const c = str.charCodeAt(i);
      a = (Math.imul(a, 33) ^ c) >>> 0;
      b = (Math.imul(b, 31) + c) >>> 0;
    }
    return a.toString(36) + b.toString(36);
  }

  /**
   * تحليل رسالة واحدة.
   * يعيد { ok: true, amount, merchant, date, time, key, categoryId } أو { ok: false, reason, key, body }
   */
  function parse({ body, received = '' }, { today, accounts = [], learned = {} }) {
    const raw = clean(body).trim();
    const n = norm(raw);
    const rec = clean(received).match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/);
    const ref = rec && rec[1] <= today ? rec[1] : today;
    const { time: ownTime, sure: timeSure } = findTime(n);
    const key = hash(n.replace(/\s+/g, ' ') + (ownTime ? '' : `|${clean(received)}`));
    const fail = (reason) => ({ ok: false, reason, key, body: raw });

    if (RX.otp.test(n)) return fail('otp');
    if (RX.declined.test(n)) return fail('declined');
    const merchant = findMerchant(raw, n);
    const rest = merchant ? n.split(norm(merchant)).join(' ') : n;
    if (RX.incoming.test(rest)) return fail('incoming');
    if (RX.reminder.test(rest)) return fail('notDebit');
    if (!RX.debit.test(rest)) return fail('notDebit');
    const acc = accountCheck(n, accounts);
    if (acc !== 'ok') return fail(acc);
    const found = findAmount(n);
    if (found.error) return fail(found.error);

    const msgDate = findDate(n, ref);
    // وقت وصول الرسالة في نفس اليوم أدق من الوقت المكتوب فيها
    const receivedTime = rec && rec[2] && (msgDate || ref) === rec[1] ? rec[2] : '';
    const masked = /\*|x{2,}|بطاقه|حساب|card|account|(?:^|\n)[ \t]*من[ \t]*:?[ \t]*\d{3,}/.test(rest);
    // الإعلانات قد تحتوي مبلغًا وكلمة "شراء"؛ رسالة العملية فيها حساب أو تاريخ أو متجر واضح
    if (!masked && !msgDate && !merchant) return fail('notDebit');

    const atm = RX.atm.test(rest);
    return {
      ok: true, key,
      amount: found.amount,
      merchant: atm ? '' : merchant,
      description: atm ? 'سحب نقدي من الصراف' : merchant || raw.split('\n')[0].slice(0, 60),
      date: msgDate || ref,
      time: receivedTime || (timeSure ? ownTime : ''),
      categoryId: atm ? '' : categorize(merchant, learned),
    };
  }

  return { split, parse, categorize, merchantKey };
})();

if (typeof module !== 'undefined') module.exports = BankSms;
