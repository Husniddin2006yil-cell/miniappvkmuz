import test from "node:test";
import assert from "node:assert/strict";
import { queryVariants } from "../translit.js";

test("латиница → кириллица (русский и узбекский профили)", () => {
  assert.ok(queryVariants("rayhon").includes("райхон"));
  assert.ok(queryVariants("rayhon").includes("райҳон"));
  assert.ok(queryVariants("yolka").includes("елка"));
  assert.ok(queryVariants("jasur").includes("жасур"));
  assert.ok(queryVariants("shahzoda").includes("шахзода"));
  assert.ok(queryVariants("qo'shiq").includes("қўшиқ"));
});

test("кириллица → латиница (несколько написаний х/ж/ы)", () => {
  const khamdam = queryVariants("хамдам");
  for (const v of ["khamdam", "xamdam", "hamdam"]) assert.ok(khamdam.includes(v), v);
  assert.ok(queryVariants("жасур").includes("jasur"));
  assert.ok(queryVariants("ёлка").includes("yolka"));
  assert.ok(queryVariants("ўзбек").includes("o'zbek"));
});

test("исходное слово — первое; числа и смешанные слова не ломаются; вариантов не больше 6", () => {
  assert.equal(queryVariants("rayhon")[0], "rayhon");
  assert.deepEqual(queryVariants("2024"), ["2024"]);
  assert.deepEqual(queryVariants("rайхон").length > 0, true);
  assert.ok(queryVariants("shahzodaxon").length <= 6);
  assert.deepEqual(queryVariants(""), [""].filter(Boolean));
});
