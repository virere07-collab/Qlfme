/**
 * Narration & Dialogue Formatter (was Qmrk), now a module of Quick Tools.
 * Narration & Dialogue Formatter for SillyTavern
 *
 * After you send a message (and optionally after the AI replies), wraps narration in *asterisks* and spoken
 * dialogue in "double quotes". Formatting only: wording, punctuation and
 * sentence order are never changed. Existing markdown, quotes, asterisks,
 * code, HTML and macros are left alone, so running it twice is a no-op.
 *
 * Install: put this folder in
 *   SillyTavern/public/scripts/extensions/third-party/narration-dialogue-formatter/
 * (or data/<user>/extensions/narration-dialogue-formatter/) and reload.
 */

const MODULE = 'narration_dialogue_formatter';

const DEFAULTS = Object.freeze({
    enabled: true,
    formatUser: true,  // your own messages
    formatAi: false,   // character messages
    wrapNarration: true,
    wrapDialogue: true,
    splitBareTags: true, // split "speech said Reza" even without punctuation
    foreignDetect: true, // treat non-English speech as dialogue
    customWords: '',     // extra non-English words, comma separated
    perspective: 'third', // 'third' | 'first' | 'second'
    autoPair: true,      // auto-close ** * *** ~~ ` `` " ' ( [ { {{ while typing
});

/* ------------------------------------------------------------------ */
/* Heuristic tables                                                    */
/* ------------------------------------------------------------------ */

const TAG_VERBS = [
    'said', 'says', 'asked', 'asks', 'replied', 'replies', 'answered', 'answers',
    'whispered', 'whispers', 'murmured', 'murmurs', 'muttered', 'mutters',
    'shouted', 'shouts', 'yelled', 'yells', 'exclaimed', 'exclaims', 'added', 'adds',
    'continued', 'continues', 'responded', 'responds', 'breathed', 'breathes',
    'snapped', 'snaps', 'growled', 'growls', 'hissed', 'hisses', 'stammered',
    'stammers', 'called', 'calls', 'announced', 'announces', 'suggested', 'suggests',
    'offered', 'offers', 'demanded', 'demands', 'retorted', 'retorts', 'teased',
    'teases', 'admitted', 'admits', 'laughed', 'laughs', 'chuckled', 'chuckles',
    'whimpered', 'whimpers', 'cried', 'cries', 'begged', 'begs', 'pleaded', 'pleads',
    'insisted', 'insists', 'remarked', 'remarks', 'declared', 'declares', 'sighed',
    'sighs', 'groaned', 'groans', 'scoffed', 'scoffs',
].join('|');

// Subject of a dialogue tag: he / she / they / a capitalised name (first-person tags are ignored on purpose).
const SUBJ = "(?:[Hh]e|[Ss]he|[Tt]hey|[A-Z][\\p{L}'’-]+(?:\\s[A-Z][\\p{L}'’-]+)?)";

const TAG_START = new RegExp(`^${SUBJ}\\s+(?:\\p{L}+ly\\s+)?(?:${TAG_VERBS})\\b`, 'u');
const INLINE_TAG = new RegExp(
    `^(.+?[,?!…]+)(\\s+)(${SUBJ}\\s+(?:\\p{L}+ly\\s+)?(?:${TAG_VERBS})\\b[^.!?…]*[.!?…]*)$`,
    'u',
);

// Dutch / Indonesian tags: "..., zegt hij zacht." / "..., dia bilang." / "..., katanya pelan."
const INLINE_TAG_ALT = new RegExp(
    '^(.+?[,?!…]+)(\\s+)(' +
    '(?:zegt|zei|vroeg|vraagt|fluistert|fluisterde|antwoordt|antwoordde|roept|riep|mompelt|mompelde)\\s+\\p{L}+\\b[^.!?…]*[.!?…]*' +
    '|(?:dia|ia|\\p{Lu}\\p{L}+)\\s+(?:bilang|berkata|tanya|bertanya|bisik|berbisik|jawab|menjawab|teriak|berteriak)\\b[^.!?…]*[.!?…]*' +
    '|(?:kata|bilang|tanya|bisik|jawab|ujar)(?:nya)?\\s+\\p{L}+[^.!?…]*[.!?…]*' +
    ')$',
    'u',
);
// Tags written WITHOUT punctuation: "I love you said Reza to Dika", "sayangku ucap reza ke dika".
const EN_BARE_VERBS = 'said|says|asked|asks|replied|replies|answered|answers|whispered|whispers|murmured|murmurs|muttered|mutters|shouted|shouts|yelled|yells|exclaimed|exclaims|responded|responds|breathed|breathes|hissed|hisses|growled|growls';
const ID_BARE_VERBS = 'ucap|ujar|bisik|teriak|seru|sahut|gumam|lirih|balas|ungkap|tanya|jawab|bilang|tegas|sambung';
const BARE_NAME = '(?:he|she|they|\\p{Lu}\\p{L}+)';
const BARE_TAGS = [
    // English: speech + "he said softly" / "Reza said"
    new RegExp(`^(.+?)(\\s+)((?:he|she|they|\\p{Lu}\\p{L}+)\\s+(?:\\p{L}+ly\\s+)?(?:${EN_BARE_VERBS})\\b[^.!?…]*[.!?…]*)$`, 'u'),
    // English: speech + "said Reza to Dika"
    new RegExp(`^(.+?)(\\s+)((?:${EN_BARE_VERBS})\\s+${BARE_NAME}\\b[^.!?…]*[.!?…]*)$`, 'u'),
    // Indonesian: speech + "ucap reza ke dika" / "bisiknya pelan"
    new RegExp(`^(.+?)(\\s+)((?:${ID_BARE_VERBS})(?:nya)?(?:\\s+\\p{L}+)?[^.!?…]*[.!?…]*)$`, 'u'),
    new RegExp(`^(.+?)(\\s+)(kata(?:nya)?(?:\\s+(?:dia|ia|aku|\\p{Lu}\\p{L}+))?[^.!?…]*[.!?…]*)$`, 'u'),
    // Indonesian: speech + "Dika berbisik pelan"
    new RegExp(`^(.+?)(\\s+)(\\p{L}+\\s+(?:berkata|bertanya|berbisik|menjawab|berteriak|berseru|bergumam|membalas)\\b[^.!?…]*[.!?…]*)$`, 'u'),
    // Dutch: speech + "zegt hij zacht"
    new RegExp(`^(.+?)(\\s+)((?:zegt|zei|vroeg|vraagt|fluistert|fluisterde|antwoordt|antwoordde|roept|riep|mompelt|mompelde)\\s+\\p{L}+\\b[^.!?…]*[.!?…]*)$`, 'u'),
];
const PURE_PAREN = /^[(（][\s\S]*[)）][.!?…。！？]*$/;
const HE_START = /^(?:he|she|they|his|her|their)(?:['’](?:s|d|ll))?\b/i;
const DET_START = /^(?:the|a|an|this|that|these|those|some|each|every)\b/i;
const YOU = /\b(?:you|your|yours|yourself|yourselves|y['’]all)\b/i;
const I_UP = /\bI\b/;
const WE = /\b(?:me|my|mine|myself|we|us|our|ours)\b|\blet['’]s\b/i;
const INTERJ = /^(?:well|oh|ah|aw|hey|hi|hello|yes|yeah|yep|yup|nope|no|okay|ok|hmm+|uh+|um+|wow|ugh|sure|fine|right|alright|oops|ouch|damn|huh|please|sorry|thanks)\b\s*[,.!?…-]/i;
const IMPER = /^(?:please|let['’]s|come on|look|listen|wait|stop|don['’]t|do not|never mind|thank you|thanks|sorry|excuse me|shut up|hold on)\b/i;
const Q_START = /^(?:what|why|how|where|when|who|whom|whose|which|can|could|would|should|will|shall|is|are|am|do|does|did|have|has|had|isn['’]t|aren['’]t|won['’]t|can['’]t|don['’]t|didn['’]t|wasn['’]t|weren['’]t)\b/i;
const ABBR = /\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|vs|etc)\.$/;
const HAS_LETTER = /\p{L}/u;

// Common non-English words (romanised JP/KR, Dutch, Indonesian, a few FR/DE/ES).
// Narration is assumed to be English, so these signal speech. Add more in the settings box.
const FOREIGN_BASE = `
desu masu deshita mashita janai dayo kedo demo ano eto maji mou nee ara ikuzo hai iie iya
anata boku watashi kimi sugoi kawaii daijoubu arigatou arigato gomen sumimasen onegai baka
yatta hontou honma meccha kirei urusai yamete hayaku matte chotto nani doushite naze souka
sou kana nande kore ohayou konnichiwa konbanwa sayonara oyasumi ganbatte kuso chikusho
itadakimasu ne ni wa wo ga ka mo na
annyeong annyeonghaseyo saranghae saranghaeyo gomawo gamsahamnida kamsahamnida mianhae aigoo
aigo daebak jinjja oppa unnie noona hyung yeobo neomu babo eotteoke mwo wae igeo geurae
johayo juseyo haeyo imnida ibnida hajima kajima bogoshipeo
ik je jij jou wij jullie hij zij hem mijn jouw uw het een niet geen maar dat dit wat wie waar
hoe waarom ja nee alsjeblieft alstublieft dankjewel bedankt goed hebben heb bent wil moet gaat
ook nog nu hier daar mooi lekker gezellig meneer mevrouw kapitein toch nou verdomme
godverdomme schatje liefje meisje jongen kom kijk luister wacht zo dus omdat als deze
aku kamu kau engkau kami kita kalian gue gua lu loe nggak ngga gak ga enggak tidak bukan
jangan dong deh sih kok lah banget udah sudah belum masih mau bisa boleh harus apa siapa
kenapa gimana bagaimana dimana kapan yang dan atau tapi karena kalau kalo cuma cuman aja
saja juga lagi sama sekali makasih maaf tolong ayo yuk sini situ sana ini itu iya enak
bagus cantik ganteng sayang cinta rindu kangen dunia lucu capek bosen males lho loh nih tuh wah
aduh astaga bapak ibu mbak kak tante
bonjour bonsoir merci monsieur madame mademoiselle oui chérie bébé
ich du und nicht nein bitte danke herr frau schatz mein dein
hola gracias señor señora querida querido vamos amigo amiga
`;
const FOREIGN_SCRIPT = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Hangul}\p{Script=Thai}\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Devanagari}]/u;
const DIACRITIC = /[àáâãäåçèéêëìíîïñòóôõöùúûüýÿāēīōūœßłśżąęøæ]/i;
const PAREN_TRANSLATION = /\S\s*[(（][^()（）]*\p{L}[^()（）]*[)）]/u;

let foreignCacheKey = null;
let foreignCache = null;
function getForeignSet(custom = '') {
    if (foreignCacheKey === custom && foreignCache) return foreignCache;
    const set = new Set(FOREIGN_BASE.split(/\s+/).filter(Boolean));
    for (const w of String(custom).split(/[,\n]+/)) {
        const k = w.trim().toLowerCase();
        if (k) set.add(k);
    }
    foreignCacheKey = custom;
    foreignCache = set;
    return set;
}

function foreignCount(text, set) {
    const words = text.toLowerCase().match(/[\p{L}'’]+/gu) || [];
    let n = 0;
    for (const w of words) {
        const k = w.replace(/['’]/g, '');
        if (set.has(w) || set.has(k) || set.has(k.replace(/(?:ku|mu|nya)$/, '')) || DIACRITIC.test(w)) n++;
    }
    return n;
}

// Spans that must never be touched (existing formatting, code, markup).
const PROTECT = new RegExp([
    '`[^`\\n]+`',
    '<[^>\\n]+>',
    '\\{\\{[^}\\n]+\\}\\}',
    'https?://\\S+',
    '!?\\[[^\\]\\n]*\\]\\([^)\\n]*\\)',
    '~~[^~]+~~',
    '\\*\\*\\*[^*]+\\*\\*\\*',
    '\\*\\*[^*]+\\*\\*',
    '\\*[^*]+\\*',
    '(?<![\\p{L}\\p{N}])_{1,2}[^_\\n]+_{1,2}(?![\\p{L}\\p{N}])',
    '"[^"]*"',
    '“[^”]*”',
    '«[^»]*»',
    '「[^」]*」',
    '『[^』]*』',
].join('|'), 'gu');

const STRAY = /[*"“”«»「」『』`<>]/;
const SKIP_LINE = /^\s*(?:#{1,6}\s|>|\||[-*_=]{3,}\s*$|[-+]\s|\d+[.)]\s|\[[^\]]*\]\s*$|\(?OOC\b)/i;

/* ------------------------------------------------------------------ */
/* Sentence handling                                                   */
/* ------------------------------------------------------------------ */

function rawSentences(text) {
    const out = [];
    const re = /(?:[.!?…]+[)）]*(?=\s)|[。！？]+[)）]*)(\s*)/gu;
    let start = 0;
    let ws = '';
    let m;
    while ((m = re.exec(text))) {
        const end = m.index + m[0].length - m[1].length;
        out.push({ t: text.slice(start, end), ws });
        ws = m[1];
        start = m.index + m[0].length;
    }
    if (start < text.length) out.push({ t: text.slice(start), ws });
    return out;
}

const countOf = (s, ch) => s.split(ch).length - 1;
const parenOpen = s => countOf(s, '(') + countOf(s, '（') > countOf(s, ')') + countOf(s, '）');

function splitSentences(text) {
    const out = [];
    for (const { t, ws } of rawSentences(text)) {
        const prev = out[out.length - 1];
        const lowerContinuation = /^[a-z]/.test(t) && !TAG_START.test(t);
        // Never split inside a parenthesis (translations often contain full stops).
        if (prev && (ABBR.test(prev.t) || lowerContinuation || parenOpen(prev.t))) {
            prev.t += ws + t;
        } else {
            out.push({ t, ws });
        }
    }
    return out;
}

function scoreSentence(s, cfg) {
    const perspective = cfg.perspective;
    const t = s.trim();
    let score = 0;
    const end = (t.match(/[.!?…。！？]+["')\]）」』]*$/) || [''])[0];

    if (/[?？]/.test(end)) score += 1.5;
    if (/[!！]/.test(end)) score += 1.5;

    if (YOU.test(t)) score += perspective === 'second' ? 0 : perspective === 'first' ? 1 : 2;
    if (perspective !== 'first' && (I_UP.test(t) || WE.test(t))) score += 2;

    if (INTERJ.test(t) || IMPER.test(t)) score += 2;
    if (/[?？]/.test(end) && Q_START.test(t)) score += 1;

    // Non-English speech, usually followed by an English translation in (parentheses).
    if (cfg.foreignDetect) {
        const outside = t.replace(/[(（][^()（）]*[)）]/g, ' ');
        if (FOREIGN_SCRIPT.test(outside)) {
            score += 3;
        } else {
            const fw = foreignCount(outside, cfg.foreign);
            const paren = PAREN_TRANSLATION.test(t);
            if (fw >= 2 || (fw >= 1 && paren)) score += 2.5;
            else if (fw === 1 || paren) score += 1;
        }
    }

    if (HE_START.test(t)) score -= 2;
    else if (DET_START.test(t)) score -= 1;
    if (TAG_START.test(t)) score -= 3;

    return score;
}

function classify(items, cfg) {
    for (const it of items) {
        it.score = scoreSentence(it.t, cfg);
        it.tag = it.forceTag || TAG_START.test(it.t);
    }
    items.forEach((cur, i) => {
        const prev = items[i - 1];
        const next = items[i + 1];
        let dlg = cur.score >= 2;
        if (!dlg && !cur.tag && !HE_START.test(cur.t)) {
            // A line followed by a tag, ending like speech, is almost certainly speech.
            if (next?.tag && /[,?!…]["')]*$/.test(cur.t) && cur.score >= 0) dlg = true;
            // Speech tends to continue across sentences.
            else if (prev?.dlg && cur.score >= 1) dlg = true;
            // A lone "(translation)" right after speech belongs to the speech.
            else if (prev?.dlg && PURE_PAREN.test(cur.t.trim())) dlg = true;
        }
        if (cur.tag) dlg = false;
        if (cur.forceDlg) dlg = true;
        cur.dlg = dlg;
    });
}

function wrapRun(run, cfg) {
    if (!HAS_LETTER.test(run.t)) return run.t;
    if (run.dlg) return cfg.wrapDialogue ? `"${run.t}"` : run.t;
    return cfg.wrapNarration ? `*${run.t}*` : run.t;
}

function splitBareTag(text, cfg) {
    for (const re of BARE_TAGS) {
        const m = text.match(re);
        if (!m) continue;
        const [, speech, ws, tag] = m;
        if (tag.trim().split(/\s+/).length > 7) continue;
        if (HE_START.test(speech.trim()) || TAG_START.test(speech.trim())) continue;
        const words = speech.trim().split(/\s+/).length;
        if (words < 3 && scoreSentence(speech, cfg) < 1.5) continue;
        return { speech, ws, tag };
    }
    return null;
}

function formatLine(line, cfg) {
    const [, lead, core, trail] = line.match(/^(\s*)([\s\S]*?)(\s*)$/);
    if (!HAS_LETTER.test(core)) return line;

    // Split "Are you okay, he asked softly." into speech + tag.
    const items = [];
    for (const it of splitSentences(core)) {
        const m = it.t.match(INLINE_TAG) || it.t.match(INLINE_TAG_ALT);
        if (m && !HE_START.test(m[1]) && scoreSentence(m[1], cfg) >= 1.5) {
            items.push({ t: m[1], ws: it.ws }, { t: m[3], ws: m[2], forceTag: true });
            continue;
        }
        const bare = cfg.splitBareTags ? splitBareTag(it.t, cfg) : null;
        if (bare) {
            items.push({ t: bare.speech, ws: it.ws, forceDlg: true }, { t: bare.tag, ws: bare.ws, forceTag: true });
            continue;
        }
        items.push(it);
    }

    classify(items, cfg);

    // Merge neighbours of the same kind into one run.
    const runs = [];
    for (const it of items) {
        const last = runs[runs.length - 1];
        if (last && last.dlg === it.dlg) last.t += it.ws + it.t;
        else runs.push({ dlg: it.dlg, t: it.t, ws: it.ws });
    }

    return lead + runs.map((r, i) => (i ? r.ws : '') + wrapRun(r, cfg)).join('') + trail;
}

/* ------------------------------------------------------------------ */
/* Paragraph / document handling                                       */
/* ------------------------------------------------------------------ */

function formatParagraph(par, cfg) {
    if (!HAS_LETTER.test(par)) return par;
    if (par.split('\n').some(l => SKIP_LINE.test(l))) return par;

    const segments = [];
    let last = 0;
    for (const m of par.matchAll(PROTECT)) {
        if (m.index > last) segments.push({ gap: true, text: par.slice(last, m.index) });
        segments.push({ gap: false, text: m[0] });
        last = m.index + m[0].length;
    }
    if (last < par.length) segments.push({ gap: true, text: par.slice(last) });

    // Unbalanced quotes/asterisks/backticks: too risky, leave the paragraph untouched.
    if (segments.some(s => s.gap && STRAY.test(s.text))) return par;

    const fmt = t => t.split('\n').map(l => formatLine(l, cfg)).join('\n');
    return segments
        .map((seg, i) => {
            if (!seg.gap) return seg.text;
            // A "(translation)" right after an existing quote is left as it is.
            const prev = segments[i - 1];
            if (prev && !prev.gap && /^["“«「『]/.test(prev.text)) {
                const m = seg.text.match(/^(\s*[(（][^()（）\n]*[)）])([\s\S]*)$/);
                if (m) return m[1] + fmt(m[2]);
            }
            return fmt(seg.text);
        })
        .join('');
}

export function formatText(text, rawCfg) {
    const cfg = { ...DEFAULTS, ...rawCfg, foreign: getForeignSet(rawCfg.customWords) };
    // Fenced code blocks (including an unclosed one) are passed through untouched.
    const blocks = text.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$))/);
    return blocks
        .map((block, i) => {
            if (i % 2) return block;
            return block
                .split(/(\n\s*\n)/)
                .map((p, j) => (j % 2 ? p : formatParagraph(p, cfg)))
                .join('');
        })
        .join('');
}

/* ------------------------------------------------------------------ */
/* SillyTavern integration                                             */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Auto-pair: type the opener, the closer appears                      */
/*   **  *  ***  ~~  `  ``  "  '  (  [  {  {{                         */
/* ------------------------------------------------------------------ */

const PAIR_TARGETS = new Set(['send_textarea', 'curEditTextarea']);
const PAIRS = [ // longest first, used for smart backspace
    ['***', '***'], ['**', '**'], ['*', '*'], ['~~', '~~'],
    ['``', '``'], ['`', '`'], ['"', '"'], ["'", "'"],
    ['(', ')'], ['[', ']'], ['{{', '}}'], ['{', '}'],
];
const OPEN_CLOSE = { '*': '*', '"': '"', "'": "'", '`': '`', '(': ')', '[': ']', '{': '}' };
const EXPAND_MAX = { '*': 3, '`': 2, '{': 2 }; // * -> ** -> ***, ` -> ``, { -> {{
const SKIP_OVER = new Set([')', ']', '}', '"', "'", '`', '*', '~']);
const WORD_CHAR = /[\p{L}\p{N}]/u;
const NEXT_OK = /^[\s)\]}.,;:!?"'`*~…-]$/;

let autoState = null; // last empty pair we inserted, so the next key can grow it
let autoBusy = false;

function apInsert(ta, text) {
    autoBusy = true;
    try {
        if (!document.execCommand('insertText', false, text)) throw new Error('execCommand');
    } catch {
        ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
    } finally {
        autoBusy = false;
    }
}

function apReplace(ta, start, end, text, caret) {
    ta.setSelectionRange(start, end);
    apInsert(ta, text);
    ta.setSelectionRange(caret, caret);
}

function apRemove(ta, start, end) {
    ta.setSelectionRange(start, end);
    autoBusy = true;
    try {
        if (!document.execCommand('delete')) throw new Error('execCommand');
    } catch {
        ta.setRangeText('', start, end, 'end');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
    } finally {
        autoBusy = false;
    }
}

function onBeforeInput(e) {
    const ta = e.target;
    if (autoBusy || e.isComposing || !e.cancelable) return;
    if (!ta || !PAIR_TARGETS.has(ta.id) || !getSettings().autoPair) return;

    const v = ta.value;
    const s = ta.selectionStart;
    const en = ta.selectionEnd;

    // Backspace inside an empty pair removes both sides.
    if (e.inputType === 'deleteContentBackward' && s === en) {
        for (const [o, c] of PAIRS) {
            if (v.slice(s - o.length, s) === o && v.slice(s, s + c.length) === c) {
                e.preventDefault();
                apRemove(ta, s - o.length, s + c.length);
                autoState = null;
                return;
            }
        }
        return;
    }

    if (e.inputType !== 'insertText' || typeof e.data !== 'string' || e.data.length !== 1) return;
    const c = e.data;
    const prev = v[s - 1] ?? '';
    const next = v[en] ?? '';
    const st = autoState;
    const fresh = !!st && s === en && st.pos === s && st.len === v.length;

    // 1) Selection + opener = wrap the selection (press again to grow * -> ** -> ***)
    if (s !== en && (c in OPEN_CLOSE || c === '~')) {
        e.preventDefault();
        const sel = v.slice(s, en);
        const o = c === '~' ? '~~' : c;
        const cl = c === '~' ? '~~' : OPEN_CLOSE[c];
        apReplace(ta, s, en, o + sel + cl, s + o.length + sel.length);
        ta.setSelectionRange(s + o.length, s + o.length + sel.length);
        autoState = null;
        return;
    }
    if (s !== en) return;

    // 2) Right after an auto-inserted empty pair: grow it (* -> **, ** -> ***, ` -> ``, { -> {{)
    if (fresh && st.ch === c && EXPAND_MAX[c]) {
        if (st.n >= EXPAND_MAX[c]) return;
        e.preventDefault();
        const n = st.n + 1;
        const cl = OPEN_CLOSE[c];
        apReplace(ta, s - st.n, s + st.n, c.repeat(n) + cl.repeat(n), s + 1);
        autoState = { pos: s + 1, len: v.length + 2, ch: c, n };
        return;
    }

    // 3) Typing the closer that is already there: just step over it
    if (next === c && SKIP_OVER.has(c)) {
        e.preventDefault();
        ta.setSelectionRange(s + 1, s + 1);
        autoState = null;
        return;
    }

    // 4) Strikethrough: second ~ makes ~~|~~
    if (c === '~') {
        if (prev === '~' && v[s - 2] !== '~' && next !== '~') {
            e.preventDefault();
            apReplace(ta, s - 1, s, '~~~~', s + 1);
            autoState = null;
        }
        return;
    }

    // 5) Plain opener: insert the pair
    if (c in OPEN_CLOSE) {
        const cl = OPEN_CLOSE[c];
        if (cl === c && (WORD_CHAR.test(prev) || prev === c)) return; // apostrophes, closing quotes
        if (next && !NEXT_OK.test(next)) return; // don't pair right before a word
        e.preventDefault();
        apReplace(ta, s, s, c + cl, s + 1);
        autoState = { pos: s + 1, len: v.length + 2, ch: c, n: 1 };
    }
}

function getSettings() {
    const { extensionSettings } = SillyTavern.getContext();
    extensionSettings[MODULE] = Object.assign({}, DEFAULTS, extensionSettings[MODULE]);
    return extensionSettings[MODULE];
}

function applyToMessage(id, { save = true, force = false } = {}) {
    const ctx = SillyTavern.getContext();
    const cfg = getSettings();
    const msg = ctx.chat?.[id];
    if (!msg || msg.is_system || typeof msg.mes !== 'string') return false;
    if (!force && (msg.is_user ? !cfg.formatUser : !cfg.formatAi)) return false;

    let out;
    try {
        out = formatText(msg.mes, cfg);
    } catch (err) {
        console.error(`[${MODULE}] formatting failed, message left unchanged`, err);
        return false;
    }
    if (out === msg.mes) return false;

    msg.mes = out;
    if (Array.isArray(msg.swipes) && typeof msg.swipes[msg.swipe_id] === 'string') {
        msg.swipes[msg.swipe_id] = out;
    }
    try {
        ctx.updateMessageBlock?.(id, msg);
    } catch (err) {
        console.debug(`[${MODULE}] message block not rendered yet`, err);
    }
    if (save) ctx.saveChat?.();
    return true;
}

function onMessageReceived(id, type) {
    if (!getSettings().enabled || type === 'impersonate') return;
    applyToMessage(Number(id));
}

function onMessageSent(id) {
    // Fires after you send, before the message is drawn and sent to the model.
    if (!getSettings().enabled) return;
    applyToMessage(Number(id), { save: false });
}

function formatLastMessage() {
    const { chat } = SillyTavern.getContext();
    for (let i = chat.length - 1; i >= 0; i--) {
        if (!chat[i].is_system) {
            const changed = applyToMessage(i, { force: true });
            toastr.info(changed ? 'Last message formatted.' : 'Nothing to change.');
            return;
        }
    }
}

function buildSettingsUi() {
    const s = getSettings();
    const html = `
    <div class="ndf-settings">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Narration &amp; Dialogue Formatter</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <label class="checkbox_label" for="ndf_enabled">
                    <input type="checkbox" id="ndf_enabled">
                    <span>Enabled</span>
                </label>
                <label class="checkbox_label" for="ndf_user">
                    <input type="checkbox" id="ndf_user">
                    <span>Format my messages</span>
                </label>
                <label class="checkbox_label" for="ndf_ai">
                    <input type="checkbox" id="ndf_ai">
                    <span>Format character messages</span>
                </label>
                <label class="checkbox_label" for="ndf_narration">
                    <input type="checkbox" id="ndf_narration">
                    <span>Wrap narration in *asterisks*</span>
                </label>
                <label class="checkbox_label" for="ndf_dialogue">
                    <input type="checkbox" id="ndf_dialogue">
                    <span>Wrap dialogue in "quotes"</span>
                </label>
                <label class="checkbox_label" for="ndf_autopair">
                    <input type="checkbox" id="ndf_autopair">
                    <span>Auto-close ** * *** ~~ \` " ' ( [ { while typing</span>
                </label>
                <label for="ndf_perspective">Narration perspective</label>
                <select id="ndf_perspective" class="text_pole">
                    <option value="third">Third person (he / she / they)</option>
                    <option value="second">Second person (you feel...)</option>
                    <option value="first">First person (I walk...)</option>
                </select>
                <label class="checkbox_label" for="ndf_bare">
                    <input type="checkbox" id="ndf_bare">
                    <span>Split speech and "said X" even without punctuation</span>
                </label>
                <label class="checkbox_label" for="ndf_foreign">
                    <input type="checkbox" id="ndf_foreign">
                    <span>Detect non-English speech (JP, KR, NL, ID...)</span>
                </label>
                <label for="ndf_words">Extra non-English words (comma separated)</label>
                <textarea id="ndf_words" class="text_pole" rows="2" placeholder="e.g. oke, gimana, tsundere"></textarea>
                <div class="flex-container" style="margin-top:8px;">
                    <input id="ndf_format_last" class="menu_button" type="button" value="Format last message">
                </div>
                <small>Formatter only changes asterisks and quotes. Wording is never altered.</small>
            </div>
        </div>
    </div>`;

    $('#extensions_settings2').append(html);

    $('#ndf_enabled').prop('checked', s.enabled).on('input', function () {
        getSettings().enabled = $(this).prop('checked');
        SillyTavern.getContext().saveSettingsDebounced();
    });
    $('#ndf_user').prop('checked', s.formatUser).on('input', function () {
        getSettings().formatUser = $(this).prop('checked');
        SillyTavern.getContext().saveSettingsDebounced();
    });
    $('#ndf_ai').prop('checked', s.formatAi).on('input', function () {
        getSettings().formatAi = $(this).prop('checked');
        SillyTavern.getContext().saveSettingsDebounced();
    });
    $('#ndf_narration').prop('checked', s.wrapNarration).on('input', function () {
        getSettings().wrapNarration = $(this).prop('checked');
        SillyTavern.getContext().saveSettingsDebounced();
    });
    $('#ndf_dialogue').prop('checked', s.wrapDialogue).on('input', function () {
        getSettings().wrapDialogue = $(this).prop('checked');
        SillyTavern.getContext().saveSettingsDebounced();
    });
    $('#ndf_autopair').prop('checked', s.autoPair).on('input', function () {
        getSettings().autoPair = $(this).prop('checked');
        SillyTavern.getContext().saveSettingsDebounced();
    });
    $('#ndf_bare').prop('checked', s.splitBareTags).on('input', function () {
        getSettings().splitBareTags = $(this).prop('checked');
        SillyTavern.getContext().saveSettingsDebounced();
    });
    $('#ndf_foreign').prop('checked', s.foreignDetect).on('input', function () {
        getSettings().foreignDetect = $(this).prop('checked');
        SillyTavern.getContext().saveSettingsDebounced();
    });
    $('#ndf_words').val(s.customWords).on('input', function () {
        getSettings().customWords = String($(this).val());
        SillyTavern.getContext().saveSettingsDebounced();
    });
    $('#ndf_perspective').val(s.perspective).on('change', function () {
        getSettings().perspective = String($(this).val());
        SillyTavern.getContext().saveSettingsDebounced();
    });
    $('#ndf_format_last').on('click', formatLastMessage);
}

const OPTION_INPUT = { enabled: 'ndf_enabled', formatAi: 'ndf_ai', autoPair: 'ndf_autopair' };

/** Used by the Quick Tools menu. Keeps the settings checkboxes in step. */
export function getOption(key) {
    return getSettings()[key];
}

export function setOption(key, value) {
    getSettings()[key] = value;
    const id = OPTION_INPUT[key];
    if (id) $(`#${id}`).prop('checked', value);
    SillyTavern.getContext().saveSettingsDebounced();
}

export { formatLastMessage };

export function init() {
    const { eventSource, eventTypes } = SillyTavern.getContext();
    buildSettingsUi();
    eventSource.on(eventTypes.MESSAGE_RECEIVED, onMessageReceived);
    eventSource.on(eventTypes.MESSAGE_SENT, onMessageSent);
    document.addEventListener('beforeinput', onBeforeInput, true);
}
