import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createDecipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, verify } from "node:crypto";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const origin = "https://schedule.example";
const good = {"Origin": origin, "CF-Connecting-IP": "192.0.2.50"};
const className = "7 «И»";
const firstId = "1".repeat(32);
const secondId = "2".repeat(32);
const token = "a".repeat(64);
const config = JSON.parse(await readFile("wrangler.jsonc", "utf8"));
const time = Math.floor(Date.now() / 1000);
const today = new Intl.DateTimeFormat("sv-SE", {timeZone:"Asia/Yekaterinburg",dateStyle:"short"}).format(time * 1000);
const weekDay = new Date(today).getUTCDay() || 7;
const date = today.split("-").reverse().join(".");
const code = String(weekDay) + "01";
const schoolExport = {
  CITY_NAME:"Екатеринбург", CLASSES:{c:"7И"}, PERIODS:{p:{b:date,e:date}},
  WEEKDAYNUM:7, FIRSTLESSONNUM:1, LESSONSINDAY:2,
  CLASS_SCHEDULE:{p:{c:{[code]:{s:["p","a"],g:["one","two"],r:["room1","room2"]}}}},
  SUBJECTS:{p:"Физика",a:"Алгебра"}, CLASSGROUPS:{one:"1 группа",two:"2 группа"},
  ROOMS:{room1:"301",room2:"302"}, LESSON_TIMES:{1:["23:20","23:55"],2:["23:56","23:59"]},
};
const prefs = {reminder:true,change:true,end:false,morning:false,evening:false,cancel:true,
  lead:10,morningTime:"08:00",eveningTime:"19:00",quiet:false,quietStart:"22:00",quietEnd:"07:00"};
const sender = generateKeyPairSync("ec", {namedCurve:"P-256"});
const receiver = generateKeyPairSync("ec", {namedCurve:"P-256"});
function point(key) {
  const {x,y} = key.export({format:"jwk"});
  return Buffer.concat([Buffer.from([4]),Buffer.from(x,"base64url"),Buffer.from(y,"base64url")]);
}
const receiverPoint = point(receiver.publicKey);
const auth = Buffer.alloc(16,7);
const vapidKey = point(sender.publicKey).toString("base64url");
const payload = (endpoint = "https://fcm.googleapis.com/fcm/send/classroom", group = "2 группа") => ({
  className, group, preferences:{...prefs}, subscription:{endpoint,keys:{p256dh:receiverPoint.toString("base64url"),auth:auth.toString("base64url")}},
});

let mf, db;
let nikaVersion = 20261204100000;
let failSource = false;
let failCheck = false;
let jsFetches = 0;
let providerStatus = 201;
const sent = [];

before(async () => {
  const {outputFiles} = await build({entryPoints:["test/harness.ts"],bundle:true,format:"esm",platform:"browser",write:false});
  mf = new Miniflare(convertV4MiniflareOptions({
    modules:true, script:outputFiles[0].text, compatibilityDate:config.compatibility_date,
    d1Databases:{DB:"test-db"}, ratelimits:{API_LIMIT:{namespace_id:"393939",simple:{limit:60,period:60}}},
    bindings:{SITE_ORIGIN:origin,VAPID_PUBLIC_KEY:vapidKey,VAPID_PRIVATE_KEY:sender.privateKey.export({format:"jwk"}).d,
      VAPID_SUBJECT:"mailto:tester@example.org"},
    outboundService: async request => {
      const url = new URL(request.url);
      if (url.hostname === "raspisanie.nikasoft.ru") {
        if (failSource) return new Response("unavailable",{status:503});
        const filename = "52013112_" + nikaVersion + ".js";
        if (url.pathname.startsWith("/check/")) return new Response(failCheck ? "invalid" : filename);
        if (url.pathname === "/52013112.html") return new Response('<script src="/static/public/' + filename + '"></script>');
        jsFetches++;
        return new Response("var NIKA = " + JSON.stringify(schoolExport) + ";");
      }
      if (url.hostname !== "fcm.googleapis.com") throw new Error("Unexpected outbound request");
      sent.push({headers:Object.fromEntries(request.headers),body:Buffer.from(await request.arrayBuffer())});
      return new Response(null,{status:providerStatus});
    },
  }));
  db = await mf.getD1Database("DB");
  const schema = await readFile("migrations/0001_push.sql","utf8");
  await db.batch(schema.split(";").map(sql=>sql.trim()).filter(Boolean).map(sql=>db.prepare(sql)));
});
after(async () => { await mf?.dispose(); });

function call(path, method="GET", data, identity=firstId+"."+token, headers=good) {
  return mf.dispatchFetch("http://worker.test"+path, {
    method, headers:{...headers,Authorization:"Bearer "+identity,...(data?{"Content-Type":"application/json"}:{})},
    body:data ? JSON.stringify(data) : undefined,
  });
}

function decrypt(body) {
  const salt=body.subarray(0,16);
  const keyLength=body[20];
  const ephemeral=body.subarray(21,21+keyLength);
  const serverKey=createPublicKey({key:{
    kty:"EC",crv:"P-256",x:ephemeral.subarray(1,33).toString("base64url"),y:ephemeral.subarray(33).toString("base64url"),
  },format:"jwk"});
  const secret=diffieHellman({privateKey:receiver.privateKey,publicKey:serverKey});
  const derive=(input,salt,info,length)=>Buffer.from(hkdfSync("sha256",input,salt,info,length));
  const ikm=derive(secret,auth,Buffer.concat([Buffer.from("WebPush: info\0"),receiverPoint,ephemeral]),32);
  const key=derive(ikm,salt,"Content-Encoding: aes128gcm\0",16);
  const nonce=derive(ikm,salt,"Content-Encoding: nonce\0",12);
  const data=body.subarray(21+keyLength);
  const decipher=createDecipheriv("aes-128-gcm",key,nonce);
  decipher.setAuthTag(data.subarray(-16));
  const plain=Buffer.concat([decipher.update(data.subarray(0,-16)),decipher.final()]);
  const end=plain.findLastIndex(byte=>byte!==0);
  assert.equal(plain[end],2);
  return JSON.parse(plain.subarray(0,end).toString());
}

test("API, CORS, ownership, provider validation, subscription settings and Web Push from workerd",async () => {
  assert.equal((await call("/health")).status,200);
  assert.equal((await call("/v1/config","GET",undefined,undefined,{Origin:"https://untrusted.example"})).status,403);
  const publicResponse=await call("/v1/config");
  assert.equal(publicResponse.headers.get("Access-Control-Allow-Origin"),origin);
  assert.deepEqual(await publicResponse.json(),{publicKey:vapidKey,className,timeZone:"Asia/Yekaterinburg"});
  assert.equal((await call("/v1/device","PUT",payload("https://localhost/private"))).status,400);
  assert.equal((await call("/v1/device","PUT",payload("https://fcm.googleapis.com@localhost/path"))).status,400);
  assert.equal((await call("/v1/device","PUT",{...payload(),className:"8 А"})).status,400);
  assert.equal((await call("/v1/device","PUT",payload())).status,200);
  assert.equal((await call("/v1/device","PUT",payload(),secondId+"."+token)).status,409);
  assert.equal((await call("/v1/device","DELETE",undefined,firstId+"."+"b".repeat(64))).status,401);
  assert.deepEqual(await (await call("/v1/device")).json(),{active:true});
  assert.equal((await call("/v1/device","PUT",payload("https://fcm.googleapis.com/fcm/send/classroom","1 группа"))).status,200);
  assert.equal(await db.prepare("SELECT class_group FROM subscriptions WHERE id=?").bind(firstId).first("class_group"),"1 группа");
  assert.equal((await call("/v1/test","POST")).status,202);
  assert.equal((await call("/v1/test","POST")).status,429);
  for (let i=0;i<80 && !sent.length;i++) await new Promise(r=>setTimeout(r,20));
  assert.equal(sent.length,1);
  assert.equal(sent[0].headers["content-encoding"],"aes128gcm");
  const [jwt,key]=/^vapid t=([^,]+), k=(.+)$/.exec(sent[0].headers.authorization).slice(1);
  assert.equal(key,vapidKey);
  const [header,claims,signature]=jwt.split(".");
  assert.ok(verify("sha256",Buffer.from(header+"."+claims),{key:sender.publicKey,dsaEncoding:"ieee-p1363"},Buffer.from(signature,"base64url")));
  assert.equal(JSON.parse(Buffer.from(claims,"base64url")).aud,"https://fcm.googleapis.com");
  assert.equal(decrypt(sent[0].body).route,"#settings");
  assert.equal((await call("/v1/device","DELETE")).status,204);
  assert.deepEqual(await (await call("/v1/device")).json(),{active:false});
});

test("five-minute trigger, normalization and snapshot failure safety", async () => {
  let result=await call("/test/use-cron?cron=*/5%20*%20*%20*%20*");
  assert.equal(result.status,200,await result.text());
  const first=await db.prepare("SELECT * FROM schedule_state").first();
  assert.equal(JSON.parse(first.days)[today].lessons[0].entries[1].subject,"Алгебра");
  assert.equal(jsFetches,1);
  await new Promise(r=>setTimeout(r,1100));
  result=await call("/test/use-cron?cron=*/5%20*%20*%20*%20*");
  assert.equal(result.status,200);
  assert.equal(jsFetches,1);
  const updated=await db.prepare("SELECT checked_at FROM schedule_state").first("checked_at");
  assert.ok(updated>first.checked_at);
  failSource=true;
  await new Promise(r=>setTimeout(r,1100));
  result=await call("/test/use-cron?cron=*/5%20*%20*%20*%20*");
  assert.equal(result.status,500);
  assert.equal(await db.prepare("SELECT checked_at FROM schedule_state").first("checked_at"),updated);
  failSource=false;
  failCheck=true;
  nikaVersion++;
  result=await call("/test/use-cron?cron=*/5%20*%20*%20*%20*");
  assert.equal(result.status,200);
  assert.equal(jsFetches,2);
  failCheck=false;
});

test("reminders filtered by class group and quiet hours, duplicate plans, expired jobs and 410 cleanup",async () => {
  const day="2099-12-04";
  const due=Date.parse(day+"T08:00:00Z")/1000;
  const data={lesson:{slot:1,number:1,start:47400,end:49800,entries:[
    {subject:"Физика",room:"301",group:"1 группа",teacher:"",cancelled:false},
    {subject:"Алгебра",room:"302",group:"2 группа",teacher:"",cancelled:false},
  ]}};
  const days=JSON.stringify({[day]:{holiday:false,lessons:[data.lesson]}});
  await db.prepare("UPDATE schedule_state SET days=?,checked_at=?").bind(days,due).run();
  assert.equal((await call("/v1/device","PUT",payload())).status,200);
  const quiet={...payload("https://fcm.googleapis.com/fcm/send/quiet","1 группа"),preferences:{...prefs,quiet:true,quietStart:"12:59",quietEnd:"13:30"}};
  assert.equal((await call("/v1/device","PUT",quiet,secondId+"."+token)).status,200);
  await call("/test/plan?now="+(due+3));
  await call("/test/plan?now="+(due+4));
  const {results}=await db.prepare("SELECT * FROM deliveries").all();
  assert.equal(results.length,1);
  assert.match(results[0].payload,/Алгебра/);
  assert.doesNotMatch(results[0].payload,/Физика/);
  const count=sent.length;
  await call("/test/deliver?now="+(due+600));
  assert.equal(sent.length,count);
  providerStatus=410;
  const delivered=await call("/test/deliver?now="+(due+5));
  assert.equal(delivered.status,200,await delivered.text());
  assert.equal(sent.length,count+1);
  assert.deepEqual(await (await call("/v1/device")).json(),{active:false});
  providerStatus=201;
});

test("normalization parity with the existing Python NikaSoft parser",async () => {
  const source=process.env.NIKASOFT_FIXTURE ? await readFile(process.env.NIKASOFT_FIXTURE,"utf8") :
    "var NIKA = "+JSON.stringify(schoolExport)+";";
  const python = execFileSync("python3",["-c",`
import json, sys
from datetime import date, timedelta
from scripts.update_schedule import convert, parse_export
day = date.fromisoformat(sys.argv[1])
print(json.dumps({key: value for key, value in convert(parse_export(sys.stdin.read())).items()
                  if day - timedelta(days=1) <= date.fromisoformat(key) <= day + timedelta(days=7)}))
`,today],{cwd:"..",input:source});
  const response=await mf.dispatchFetch("http://worker.test/test/normalize?day="+today,{method:"POST",body:source});
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),JSON.parse(python));
});

test("substitution, time and room changes remain scoped; missing days are never cancellations", async () => {
  const day="2099-12-04";
  const now=Date.parse(day+"T08:00:00Z")/1000;
  const split={slot:1,number:1,start:47400,end:49800,entries:[
    {subject:"Физика",room:"301",group:"1 группа",teacher:"",cancelled:false},
    {subject:"Алгебра",room:"302",group:"2 группа",teacher:"",cancelled:false},
  ]};
  const byDay=(lesson)=>({[day]:{holiday:false,lessons:[lesson]}});
  let response=await call("/test/events?now="+now,"POST",{
    before:byDay(split),after:byDay({...split,entries:[split.entries[0],{...split.entries[1],subject:"Геометрия"}]}),minute:now,
  });
  let result=await response.json();
  assert.deepEqual(result.changes.map(event=>event.group),["all","2 группа"]);
  assert.match(result.changes[1].payload.body,/Вместо «Алгебра» — «Геометрия»/);
  assert.equal(result.timed.find(event=>event.group==="2 группа"&&event.kind==="reminder").setting,10);
  response=await call("/test/events?now="+now,"POST",{
    before:byDay(split),after:byDay({...split,slot:2,start:48000,end:50700,
      entries:split.entries.map(row=>({...row,room:"304"}))}),minute:now,
  });
  result=await response.json();
  assert.match(result.changes[0].payload.body,/13:20–14:05.*изменился порядок.*каб. 304/);
  response=await call("/test/events?now="+now,"POST",{before:byDay(split),after:{},minute:now});
  assert.deepEqual((await response.json()).changes,[]);
  response=await call("/test/events?now="+now,"POST",{
    before:byDay(split),after:byDay({...split,explicit_cancel:true,entries:split.entries.map(row=>({...row,cancelled:true}))}),minute:now,
  });
  assert.deepEqual((await response.json()).changes.map(event=>event.kind),["cancel","cancel","cancel"]);
});

test("one Worker invocation encrypts a bounded batch; concurrent claims do not send twice", async t => {
  const clock=Math.floor(Date.now()/1000);
  const devices=Array.from({length:12},(_,index)=>String(index+20).padStart(32,"0"));
  const statements=[];
  for(const id of devices) {
    const subscriber=payload("https://fcm.googleapis.com/fcm/send/"+id).subscription;
    statements.push(db.prepare(`
      INSERT INTO subscriptions(id,token_hash,endpoint,push_json,class_name,class_group,time_zone,prefs,created_at,active_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)
    `).bind(id,"hash",subscriber.endpoint,JSON.stringify(subscriber),className,"2 группа","Asia/Yekaterinburg",JSON.stringify(prefs),clock,clock));
    statements.push(db.prepare(`
      INSERT INTO deliveries(subscriber,event,kind,day,payload,settings_version,next_at,expires_at)
      VALUES(?,'burst','test','',?,1,?,?)
    `).bind(id,JSON.stringify({title:"Load check",body:"Local batch",route:"#settings",tag:id}),clock,clock+90));
  }
  await db.batch(statements);
  const before=sent.length;
  const start=performance.now();
  const run=await call("/test/deliver?now="+clock);
  const elapsed=performance.now()-start;
  assert.equal(run.status,200);
  assert.equal(sent.length-before,8);
  const calls=await Promise.all([call("/test/deliver?now="+clock),call("/test/deliver?now="+clock)]);
  assert.ok(calls.every(response=>response.status===200));
  assert.equal(sent.length-before,12);
  assert.equal(new Set(sent.slice(before).map(row=>decrypt(row.body).tag)).size,12);
  t.diagnostic("Eight jobs via workerd/D1 and stubbed upstream in " + elapsed.toFixed(1) + " ms elapsed");
});
