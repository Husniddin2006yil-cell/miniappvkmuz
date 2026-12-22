// Проверка переводов Mini App: три языка, одинаковые ключи, нет русских букв в en/uz,
// и все ключи, которые использует index.html и app.js, действительно существуют.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { BOT_TEXT, LANGS } from "../texts.js";

const require = createRequire(import.meta.url);
const I18N = require("../../i18n.js");
const root = new URL("../../", import.meta.url);
const html = readFileSync(new URL("index.html", root), "utf8");
const appJs = readFileSync(new URL("app.js", root), "utf8");
const CYRILLIC = /[А-Яа-яЁё]/;

test("поддерживаются ровно три языка: ru, en, uz", () => {
  assert.deepEqual([...I18N.LANGS].sort(), ["en", "ru", "uz"]);
  assert.deepEqual([...LANGS].sort(), ["en", "ru", "uz"]);
});

test("во всех языках одинаковый набор ключей и нет пустых значений", () => {
  const base = Object.keys(I18N.DICT.ru).sort();
  for (const lang of ["en", "uz"]) {
    assert.deepEqual(Object.keys(I18N.DICT[lang]).sort(), base, `ключи ${lang} отличаются от ru`);
  }
  for (const lang of I18N.LANGS) {
    for (const [key, value] of Object.entries(I18N.DICT[lang])) assert.ok(String(value).trim(), `${lang}:${key} пусто`);
  }
});

test("в английском и узбекском нет кириллицы", () => {
  for (const lang of ["en", "uz"]) {
    for (const [key, value] of Object.entries(I18N.DICT[lang])) assert.ok(!CYRILLIC.test(value), `${lang}:${key} содержит кириллицу`);
  }
});

test("плейсхолдеры {name} совпадают во всех языках", () => {
  const vars = text => (String(text).match(/\{(\w+)\}/g) || []).sort().join(",");
  for (const key of Object.keys(I18N.DICT.ru)) {
    assert.equal(vars(I18N.DICT.en[key]), vars(I18N.DICT.ru[key]), `${key}: en`);
    assert.equal(vars(I18N.DICT.uz[key]), vars(I18N.DICT.ru[key]), `${key}: uz`);
  }
});

test("все ключи из index.html существуют", () => {
  const used = [...html.matchAll(/data-i18n(?:-html|-placeholder|-aria)?="([^"]+)"/g)].map(match => match[1]);
  assert.ok(used.length > 80);
  for (const key of used) assert.ok(I18N.DICT.ru[key], `нет ключа ${key}`);
});

test("все ключи t(...) и строковые ключи в app.js существуют", () => {
  const direct = [...appJs.matchAll(/\bt\(\s*"([a-z0-9_.]+)"/g)].map(match => match[1]);
  const prefixes = new Set(Object.keys(I18N.DICT.ru).map(key => key.split(".")[0]));
  const literal = [...appJs.matchAll(/"([a-z0-9_]+\.[a-z0-9_.]+)"/g)].map(match => match[1]).filter(key => prefixes.has(key.split(".")[0]));
  assert.ok(direct.length > 50);
  for (const key of new Set([...direct, ...literal])) assert.ok(I18N.DICT.ru[key], `нет ключа ${key}`);
});

test("тексты бота: одинаковые ключи в трёх языках", () => {
  const base = Object.keys(BOT_TEXT.ru).sort();
  for (const lang of ["en", "uz"]) assert.deepEqual(Object.keys(BOT_TEXT[lang]).sort(), base);
});

test("определение языка: uz → uz, русскоязычные → ru, остальные → en", () => {
  assert.equal(I18N.normalize("uz"), "uz");
  assert.equal(I18N.normalize("ru-RU"), "ru");
  assert.equal(I18N.normalize("kk"), "ru");
  assert.equal(I18N.normalize("de"), "en");
  assert.equal(I18N.normalize(undefined), "ru");
});
