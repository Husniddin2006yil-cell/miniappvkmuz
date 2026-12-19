import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

const BOT_TOKEN="music_test_token";const enc=new TextEncoder();
async function hmac(key,data){const k=await crypto.subtle.importKey("raw",key,{name:"HMAC",hash:"SHA-256"},false,["sign"]);return new Uint8Array(await crypto.subtle.sign("HMAC",k,enc.encode(data)));}
function hex(bytes){return [...bytes].map(x=>x.toString(16).padStart(2,"0")).join("");}
async function initData(id=12345){const p=new URLSearchParams();p.set("auth_date",String(Math.floor(Date.now()/1000)));p.set("user",JSON.stringify({id,first_name:"Test",username:"tester"}));const check=[...p.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`${k}=${v}`).join("\n");const secret=await hmac(enc.encode("WebAppData"),BOT_TOKEN);p.set("hash",hex(await hmac(secret,check)));return p.toString();}
function fakeDb(track={id:"t1",title:"Qo‘shiq",artist:"Ijrochi",album:"Albom",duration:120,file_id:"DO_NOT_DISCLOSE",file_unique_id:"unique",file_size:12_000_000,mime_type:"audio/mpeg",search_norm:"qoshiq ijrochi albom",uploader_id:"12345",status:"approved",created_at:1,play_count:4}){
 const calls=[];return {calls,prepare(sql){const st={sql,values:[],bind(...v){this.values=v;return this},async run(){calls.push({kind:"run",sql,values:this.values});return {meta:{changes:1}}},async first(){calls.push({kind:"first",sql,values:this.values});if(sql.includes("FROM tracks WHERE id=? AND status='approved'"))return track;if(sql.includes("SELECT count FROM api_rate_limits"))return {count:1};return null},async all(){calls.push({kind:"all",sql,values:this.values});if(sql.includes("FROM tracks t WHERE"))return {results:[track]};return {results:[]}}};return st},async batch(statements){calls.push({kind:"batch",statements});return [{meta:{changes:1}},{meta:{changes:1}}]}};
}
function post(path,body){return new Request(`https://worker.test${path}`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});}

test("invalid initData is rejected before database use by music APIs",async()=>{const DB=fakeDb();const r=await worker.fetch(post("/api/music/catalog",{initData:"invalid"}),{DB,BOT_TOKEN});assert.equal(r.status,401);assert.equal(DB.calls.length,0);});

test("catalog returns approved public metadata but never Telegram file identifiers",async()=>{const DB=fakeDb();const r=await worker.fetch(post("/api/music/catalog",{initData:await initData(),mode:"recent"}),{DB,BOT_TOKEN});const d=await r.json();assert.equal(r.status,200);assert.equal(d.items.length,1);assert.equal(d.items[0].title,"Qo‘shiq");assert.equal(Object.hasOwn(d.items[0],"file_id"),false);assert.equal(JSON.stringify(d).includes("DO_NOT_DISCLOSE"),false);});

test("catalog query binds transliterated query variants",async()=>{const DB=fakeDb();const r=await worker.fetch(post("/api/music/catalog",{initData:await initData(),query:"mama"}),{DB,BOT_TOKEN});assert.equal(r.status,200);const q=DB.calls.find(x=>x.kind==="all"&&x.sql.includes("search_norm LIKE"));assert.ok(q);assert.ok(q.values.some(x=>String(x).includes("мама")));});

test("non-admin cannot access moderation APIs",async()=>{const DB=fakeDb();const r=await worker.fetch(post("/api/music/admin/pending",{initData:await initData(98765)}),{DB,BOT_TOKEN,ADMIN_IDS:"12345"});assert.equal(r.status,403);});

test("standard Bot API audio download over 20 MB returns an explicit non-streamable response",async t=>{const track={id:"t1",file_id:"opaque",file_size:30*1024*1024,mime_type:"audio/mpeg"};const DB=fakeDb(track);const old=globalThis.fetch;globalThis.fetch=async input=>{const u=String(input);assert.ok(u.startsWith("https://api.telegram.org/botmusic_test_token/"));return new Response(JSON.stringify({ok:true,result:{file_size:30*1024*1024,file_path:"music/oversized.mp3"}}),{headers:{"Content-Type":"application/json"}})};t.after(()=>{globalThis.fetch=old});const auth=await initData();const makeEnv={DB,BOT_TOKEN};const u=await worker.fetch(post("/api/music/stream-url",{initData:auth,trackId:"t1"}),makeEnv);assert.equal(u.status,200);const {url}=await u.json();const response=await worker.fetch(new Request(url),makeEnv);assert.equal(response.status,413);const body=await response.text();assert.match(body,/20 MB/);assert.equal(body.includes(BOT_TOKEN),false);});
