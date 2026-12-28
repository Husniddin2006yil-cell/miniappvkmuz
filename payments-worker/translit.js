// Поиск по кириллице и латинице: «Rayhon» находит «Райхон» и наоборот (русский и узбекский варианты написания).
const APOS = /[ʻʼ’‘`´]/g;
const isCyr = word => /[\u0400-\u04FF]/.test(word);
const isLat = word => /[a-z]/.test(word);

// Латиница → кириллица. Профили: ru (q→к, h→х) и uz (q→қ, h→ҳ, o'→ў, g'→ғ).
function latToCyr(word, uz) {
  const w = word.replace(APOS, "'");
  const pairs = uz
    ? [["o'", "ў"], ["g'", "ғ"], ["sh", "ш"], ["ch", "ч"], ["yo", "е"], ["yu", "ю"], ["ya", "я"], ["ye", "е"], ["ts", "ц"], ["ng", "нг"]]
    : [["sh", "ш"], ["ch", "ч"], ["zh", "ж"], ["kh", "х"], ["yo", "е"], ["yu", "ю"], ["ya", "я"], ["ye", "е"], ["ts", "ц"]];
  const single = {
    a: "а", b: "б", d: "д", e: "е", f: "ф", g: "г", h: uz ? "ҳ" : "х", i: "и", j: "ж", k: "к", l: "л", m: "м", n: "н", o: "о",
    p: "п", q: uz ? "қ" : "к", r: "р", s: "с", t: "т", u: "у", v: "в", w: "в", x: "х", y: "й", z: "з", "'": "",
  };
  let out = "";
  for (let i = 0; i < w.length;) {
    const pair = pairs.find(([lat]) => w.startsWith(lat, i));
    if (pair) { out += pair[1]; i += pair[0].length; continue; }
    out += single[w[i]] ?? w[i];
    i++;
  }
  return out;
}

// Кириллица → латиница. Профили отличаются написанием х/ж/ы/ц и апострофами у ў/ғ.
const CYR_PROFILES = [
  { х: "kh", ж: "zh", ы: "y", ц: "ts", ҳ: "h", қ: "q", ғ: "g'", ў: "o'" },
  { х: "x", ж: "j", ы: "i", ц: "ts", ҳ: "h", қ: "q", ғ: "g'", ў: "o'" },
  { х: "h", ж: "j", ы: "i", ц: "ts", ҳ: "h", қ: "q", ғ: "g", ў: "o" },
];
const CYR_BASE = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o",
  п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", ч: "ch", ш: "sh", щ: "sh", э: "e", ю: "yu", я: "ya", ъ: "", ь: "",
};
function cyrToLat(word, profile) {
  let out = "";
  for (const ch of word) out += profile[ch] ?? CYR_BASE[ch] ?? ch;
  return out;
}

// Варианты одного слова запроса (уже в нижнем регистре). Первым идёт исходное слово.
export function queryVariants(word, max = 6) {
  const base = String(word || "");
  const variants = new Set([base]);
  if (isCyr(base) && !isLat(base)) {
    for (const profile of CYR_PROFILES) variants.add(cyrToLat(base, profile));
  } else if (isLat(base) && !isCyr(base)) {
    variants.add(latToCyr(base, false));
    variants.add(latToCyr(base, true));
    variants.add(base.replace(APOS, "'").replace(/'/g, ""));
  }
  return [...variants].map(v => v.replaceAll("ё", "е")).filter((v, i, all) => v && all.indexOf(v) === i).slice(0, max);
}
