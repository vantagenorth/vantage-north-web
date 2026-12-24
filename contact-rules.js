// Name, email and phone rules, shared by the booking page (book.html, as window.VNContact)
// and the server (api/checkout.js, via require), so both always agree.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.VNContact = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    // ---------- Name ----------

    // First and last name: at least two words with a letter in them, in any alphabet.
    function checkName(raw) {
        const value = String(raw || '').trim().replace(/\s+/g, ' ');
        if (!value) return { ok: false, error: 'Please add your full name.' };
        if (value.split(' ').filter((w) => /\p{L}/u.test(w)).length < 2) {
            return { ok: false, error: 'Please enter your first and last name.' };
        }
        return { ok: true, value };
    }

    // ---------- Email ----------

    // Endings that do not exist and are always a slip for .com
    const COM_TYPOS = ['con', 'cmo', 'ocm', 'comm', 'coom', 'vom', 'xom', 'cim', 'cpm', 'conm', 'comn'];
    const DOMAIN_TYPOS = {
        'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gamil.com': 'gmail.com',
        'gnail.com': 'gmail.com', 'gmaill.com': 'gmail.com', 'gmali.com': 'gmail.com', 'gmil.com': 'gmail.com',
        'hotmial.com': 'hotmail.com', 'hotmal.com': 'hotmail.com', 'hotmai.com': 'hotmail.com', 'hotmil.com': 'hotmail.com',
        'yaho.com': 'yahoo.com', 'yahooo.com': 'yahoo.com', 'yhaoo.com': 'yahoo.com',
        'outlok.com': 'outlook.com', 'outloook.com': 'outlook.com', 'outlok.co': 'outlook.com',
        'iclod.com': 'icloud.com', 'icoud.com': 'icloud.com', 'icloud.co': 'icloud.com',
    };
    const FAKE_DOMAINS = new Set([
        'example.com', 'example.org', 'example.net', 'test.com', 'email.test',
        // Throwaway inboxes
        'mailinator.com', 'guerrillamail.com', 'guerrillamail.net', 'sharklasers.com', '10minutemail.com', '10minutemail.net',
        'temp-mail.org', 'tempmail.com', 'tempmail.net', 'tempmailo.com', 'yopmail.com', 'yopmail.fr', 'yopmail.net',
        'trashmail.com', 'getnada.com', 'throwawaymail.com', 'dispostable.com', 'maildrop.cc', 'fakeinbox.com',
        'mintemail.com', 'mailnesia.com', 'mohmal.com', 'emailondeck.com', 'moakt.com', 'discard.email',
    ]);
    const FREE_PROVIDERS = /^(gmail|googlemail|yahoo|hotmail|outlook|live|icloud|me|aol|proton|protonmail)\./;
    const FAKE_NAMES = /^(test(ing|er|email|user)?\d*|dummy|fake|asdf\w*|qwerty\w*|noe?mail|no-email|none|nobody|example|(.)\3{2,})$/;

    // Returns { ok: true, value } or { ok: false, error, suggestion? }
    function checkEmail(raw) {
        const value = String(raw || '').trim().toLowerCase();
        const fail = (error, suggestion) => ({ ok: false, error, ...(suggestion ? { suggestion } : {}) });
        if (!value) return fail('Please enter an email address.');

        const at = value.lastIndexOf('@');
        if (at < 1 || value.indexOf('@') !== at || at === value.length - 1) {
            return fail('Please enter a full email address, e.g. name@gmail.com.');
        }
        const local = value.slice(0, at);
        const domain = value.slice(at + 1);
        if (!domain.includes('.')) {
            return fail(`The email is missing its ending after "${domain}", such as .com or .ae.`);
        }
        const labels = domain.split('.');
        const tld = labels[labels.length - 1];
        if (
            value.length > 254 || local.length > 64 ||
            !/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/.test(local) ||
            !labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) ||
            !/^([a-z]{2,}|xn--[a-z0-9-]+)$/.test(tld)
        ) {
            return fail('That email address does not look right. Please check it.');
        }

        let fixed = domain;
        if (COM_TYPOS.includes(tld)) fixed = [...labels.slice(0, -1), 'com'].join('.');
        if (/^gmail\./.test(fixed)) fixed = 'gmail.com'; // Gmail only exists as .com
        fixed = DOMAIN_TYPOS[fixed] || fixed;
        if (fixed !== domain) return fail('That email address looks mistyped.', `${local}@${fixed}`);

        const real = 'Please enter a real email address. Your confirmation and report are sent there.';
        const isFakeDomain = labels.some((_, i) => FAKE_DOMAINS.has(labels.slice(i).join('.')));
        if (isFakeDomain || ['test', 'example', 'invalid', 'localhost', 'local'].includes(tld)) return fail(real);
        if (FREE_PROVIDERS.test(domain) && FAKE_NAMES.test(local)) return fail(real);
        if (domain === 'gmail.com' && !/^[a-z0-9]{6,30}$/.test(local.split('+')[0].replace(/\./g, ''))) {
            return fail('That is not a valid Gmail address. Please check the part before the @.');
        }
        return { ok: true, value };
    }

    // ---------- Phone ----------

    // ISO code, name, dialling code. The UAE is first so it is the default.
    // Where a code is shared (+1, +7, +44...), the first country listed here is the one detected.
    const COUNTRIES = `AE,United Arab Emirates,971
AF,Afghanistan,93|AL,Albania,355|DZ,Algeria,213|AD,Andorra,376|AO,Angola,244|AR,Argentina,54|AM,Armenia,374|AW,Aruba,297|AU,Australia,61|AT,Austria,43|AZ,Azerbaijan,994
BH,Bahrain,973|BD,Bangladesh,880|BY,Belarus,375|BE,Belgium,32|BZ,Belize,501|BJ,Benin,229|BT,Bhutan,975|BO,Bolivia,591|BA,Bosnia and Herzegovina,387|BW,Botswana,267|BR,Brazil,55|BN,Brunei,673|BG,Bulgaria,359|BF,Burkina Faso,226|BI,Burundi,257
KH,Cambodia,855|CM,Cameroon,237|CA,Canada,1|CV,Cape Verde,238|CF,Central African Republic,236|TD,Chad,235|CL,Chile,56|CN,China,86|CO,Colombia,57|KM,Comoros,269|CG,Congo,242|CD,Congo (DRC),243|CR,Costa Rica,506|CI,Côte d'Ivoire,225|HR,Croatia,385|CU,Cuba,53|CW,Curaçao,599|CY,Cyprus,357|CZ,Czechia,420
DK,Denmark,45|DJ,Djibouti,253|EC,Ecuador,593|EG,Egypt,20|SV,El Salvador,503|GQ,Equatorial Guinea,240|ER,Eritrea,291|EE,Estonia,372|SZ,Eswatini,268|ET,Ethiopia,251
FO,Faroe Islands,298|FJ,Fiji,679|FI,Finland,358|FR,France,33|PF,French Polynesia,689|GA,Gabon,241|GM,Gambia,220|GE,Georgia,995|DE,Germany,49|GH,Ghana,233|GI,Gibraltar,350|GR,Greece,30|GL,Greenland,299|GP,Guadeloupe,590|GT,Guatemala,502|GN,Guinea,224|GW,Guinea-Bissau,245|GY,Guyana,592
HT,Haiti,509|HN,Honduras,504|HK,Hong Kong,852|HU,Hungary,36|IS,Iceland,354|IN,India,91|ID,Indonesia,62|IR,Iran,98|IQ,Iraq,964|IE,Ireland,353|IL,Israel,972|IT,Italy,39
JP,Japan,81|JO,Jordan,962|KZ,Kazakhstan,7|KE,Kenya,254|XK,Kosovo,383|KW,Kuwait,965|KG,Kyrgyzstan,996|LA,Laos,856|LV,Latvia,371|LB,Lebanon,961|LS,Lesotho,266|LR,Liberia,231|LY,Libya,218|LI,Liechtenstein,423|LT,Lithuania,370|LU,Luxembourg,352
MO,Macau,853|MG,Madagascar,261|MW,Malawi,265|MY,Malaysia,60|MV,Maldives,960|ML,Mali,223|MT,Malta,356|MQ,Martinique,596|MR,Mauritania,222|MU,Mauritius,230|MX,Mexico,52|MD,Moldova,373|MC,Monaco,377|MN,Mongolia,976|ME,Montenegro,382|MA,Morocco,212|MZ,Mozambique,258|MM,Myanmar,95
NA,Namibia,264|NP,Nepal,977|NL,Netherlands,31|NC,New Caledonia,687|NZ,New Zealand,64|NI,Nicaragua,505|NE,Niger,227|NG,Nigeria,234|KP,North Korea,850|MK,North Macedonia,389|NO,Norway,47|OM,Oman,968
PK,Pakistan,92|PS,Palestine,970|PA,Panama,507|PG,Papua New Guinea,675|PY,Paraguay,595|PE,Peru,51|PH,Philippines,63|PL,Poland,48|PT,Portugal,351|QA,Qatar,974|RE,Réunion,262|RO,Romania,40|RU,Russia,7|RW,Rwanda,250
WS,Samoa,685|SM,San Marino,378|ST,São Tomé and Príncipe,239|SA,Saudi Arabia,966|SN,Senegal,221|RS,Serbia,381|SC,Seychelles,248|SL,Sierra Leone,232|SG,Singapore,65|SK,Slovakia,421|SI,Slovenia,386|SB,Solomon Islands,677|SO,Somalia,252|ZA,South Africa,27|KR,South Korea,82|SS,South Sudan,211|ES,Spain,34|LK,Sri Lanka,94|SD,Sudan,249|SR,Suriname,597|SE,Sweden,46|CH,Switzerland,41|SY,Syria,963
TW,Taiwan,886|TJ,Tajikistan,992|TZ,Tanzania,255|TH,Thailand,66|TL,Timor-Leste,670|TG,Togo,228|TO,Tonga,676|TN,Tunisia,216|TR,Türkiye,90|TM,Turkmenistan,993
UG,Uganda,256|UA,Ukraine,380|GB,United Kingdom,44|US,United States / Caribbean,1|UY,Uruguay,598|UZ,Uzbekistan,998|VU,Vanuatu,678|VE,Venezuela,58|VN,Vietnam,84|YE,Yemen,967|ZM,Zambia,260|ZW,Zimbabwe,263`
        .split(/[|\n]/)
        .map((row) => { const [iso, name, dial] = row.trim().split(','); return { iso, name, dial }; });

    // Number after the dialling code. Only countries we are sure of are strict; the rest use
    // DEFAULT_RULE, so a genuine overseas client is never turned away.
    const DEFAULT_RULE = /^\d{5,12}$/;
    const RULES = {
        971: /^(5\d{8}|[234679]\d{7})$/, // mobile 5X XXX XXXX, or landline
        1: /^[2-9]\d{2}[2-9]\d{6}$/,
        7: /^\d{10}$/, 20: /^\d{8,10}$/, 27: /^\d{9}$/, 31: /^\d{9}$/, 33: /^\d{9}$/, 34: /^\d{9}$/, 41: /^\d{9}$/,
        44: /^\d{9,10}$/, 61: /^\d{9}$/, 65: /^\d{8}$/, 86: /^\d{10,11}$/, 90: /^\d{10}$/, 91: /^\d{10}$/,
        92: /^\d{9,10}$/, 852: /^\d{8}$/, 961: /^\d{7,8}$/, 965: /^\d{8}$/, 966: /^\d{9}$/, 968: /^\d{8}$/,
        973: /^\d{8}$/, 974: /^\d{8}$/,
    };
    // Countries where a leading 0 is part of the number, not a prefix to drop
    const KEEPS_ZERO = new Set(['39', '378', '225', '242']);

    // "٠٥٠" and "۰۵۰" to "050"
    const latinDigits = (t) => t
        .replace(/[\u0660-\u0669]/g, (c) => String(c.charCodeAt(0) - 0x0660))
        .replace(/[\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) - 0x06F0));

    function byIso(iso) {
        return COUNTRIES.find((c) => c.iso === iso) || COUNTRIES[0];
    }

    // "+44 7911..." or "0044 7911..." to its country and the rest. Null without a known code.
    // preferIso wins where a code is shared, e.g. Canada over the US.
    function splitInternational(raw, preferIso) {
        const text = latinDigits(String(raw || '')).trim();
        const m = text.match(/^(?:\+|00)([\s\S]*)$/);
        if (!m) return null;
        const digits = m[1].replace(/\D/g, '');
        for (let n = 3; n >= 1; n--) {
            const matches = COUNTRIES.filter((c) => c.dial === digits.slice(0, n));
            if (!matches.length) continue;
            const main = { 1: 'US', 7: 'RU' }[matches[0].dial];
            const country = matches.find((c) => c.iso === preferIso) || matches.find((c) => c.iso === main) || matches[0];
            return { country, national: digits.slice(n) };
        }
        return { country: null, national: digits };
    }

    function isDummyNumber(dial, n) {
        if (/^\d{0,3}0{7}$/.test(n)) return true;                      // 50 000 0000
        if (dial !== '971' && /^(\d)\1+$/.test(n)) return true;        // 1111111111 (055 555 5555 is a real UAE number)
        if ('01234567890'.includes(n) || '9876543210'.includes(n)) return true;
        return dial === '971' && n === '501234567';                    // our own placeholder
    }

    // A number typed with + or 00 uses its own code; otherwise the chosen country's.
    // Returns { ok: true, value: '+971 50 123 4567', iso, national } or { ok: false, error }
    function checkPhone(raw, iso) {
        const text = latinDigits(String(raw || '')).trim();
        const fail = (error) => ({ ok: false, error });
        if (!text) return fail('Please enter a phone number.');
        if (!/^\+?[\d\s().\-/\u200e\u200f\u202a-\u202e\u2066-\u2069]+$/.test(text)) return fail('A phone number can only contain digits.');

        const intl = splitInternational(text, iso);
        if (intl && !intl.country) return fail('That country code was not recognised.');
        const country = intl ? intl.country : byIso(iso);
        const { dial } = country;
        const rule = RULES[dial] || DEFAULT_RULE;

        let n = intl ? intl.national : text.replace(/\D/g, '');
        if (!KEEPS_ZERO.has(dial)) n = n.replace(/^0/, '');
        // Code typed again without a +, e.g. 971501234567
        if (!rule.test(n) && n.startsWith(dial)) {
            const rest = n.slice(dial.length).replace(/^0/, '');
            if (rule.test(rest)) n = rest;
        }
        if (dial === '7' && /^8\d{10}$/.test(n)) n = n.slice(1);

        if (!rule.test(n)) {
            return fail(dial === '971'
                ? 'Please enter a valid UAE number, e.g. 50 123 4567.'
                : `That does not look like a valid ${country.name} number. Please check the digits and country code.`);
        }
        if (isDummyNumber(dial, n)) return fail('Please enter a real phone number so we can reach you about the inspection.');

        const national = dial !== '971' ? n
            : n.length === 9 ? n.replace(/^(\d{2})(\d{3})(\d{4})$/, '$1 $2 $3')
            : n.replace(/^(\d)(\d{3})(\d{4})$/, '$1 $2 $3');
        return { ok: true, value: `+${dial} ${national}`, iso: country.iso, national };
    }

    return { COUNTRIES, checkName, checkEmail, checkPhone };
});
