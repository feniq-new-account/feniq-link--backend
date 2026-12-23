const { chromium } = require('playwright'); const fs=require('fs'); const R=JSON.parse(fs.readFileSync('ready.json'));
const only=process.argv[2]; const NOW=new Date('2026-12-23T13:00:00Z'); const bad=new Set(); const mine={};
const BAD=/حذف|إلغاء|تسجيل|كلمة|حفظ|قبول|رفض|اعتماد|إرسال|تفريغ|تصدير|إيقاف|EN|تحديث|تعديل|إضافة|دفع|واتساب|موافقة|تفعيل|إنشاء|نشر|توصيل|طباعة|تنزيل|ترتيب/;
const hdr={authorization:'Bearer '+R.users[only]};
const get=async k=>{if(mine[k])return mine[k];const r=await fetch('http://127.0.0.1:4200/api'+k,{headers:hdr});if(!r.ok){bad.add(r.status+' '+k);return null}return mine[k]=await r.json()};
(async()=>{const b=await chromium.launch();const c=await b.newContext({viewport:{width:1280,height:900},locale:'ar'});await c.clock.setFixedTime(NOW);
await c.addInitScript(t=>{localStorage.setItem('phoenix.admin.token',t);localStorage.setItem('phoenix_lang','ar');window.confirm=()=>false;window.prompt=()=>null;window.open=()=>null},R.users[only]);
c.on('response',async r=>{const u=r.url();if(!u.startsWith('http://127.0.0.1:4200/api')||r.request().method()!=='GET')return;const k=u.slice(25);if(r.status()>=400){bad.add(r.status()+' '+k);return}try{mine[k]=await r.json()}catch{}});
await c.route('**/api/**',r=>r.request().method()==='GET'||r.request().method()==='OPTIONS'?r.continue():r.abort());
const lim=async(q,n,fn)=>{q=[...q];await Promise.all(Array.from({length:n},async()=>{while(q.length)await fn(q.shift())}))};
const adm=only==='admin';
let tabs=(adm?['dashboard','controls','analytics','accounts','registration','pharmacy-licences','warehouse-access','warehouse-credit','visit-verification','distribution','notifications','complaints','offers','advertisements/general','advertisements/packages','discount-codes','products','catalog','catalog-requests','manufacturers','categories','commission','exchange-rate','features','app-release','maintenance'].map(x=>'/admin/'+x)
 :['settings','orders','insights','accounting','debts','settlement','returns','complaints','reviews','reps','offers','products','discount-codes','field-operations','advertisements/general','advertisements/packages'].map(x=>'/warehouse/'+x));
let details=[];
if(!adm)for(const m of (await get('/warehouse/manufacturers?inCatalog=true')).manufacturers||[])await get('/warehouse/products?limit=20&manufacturer='+encodeURIComponent(m.manufacturerAr||m.nameAr||m.name));
if(adm){const w=await get('/admin/warehouses?search=&limit=20');for(const x of w.warehouses){await get(`/admin/warehouses/${x.id}/subscription`);await get(`/admin/warehouses/${x.id}/members`);await get(`/admin/warehouses/${x.id}/entitlements`);await get(`/admin/feature-control/audit?warehouseId=${x.id}`)}
 const all=async(k,n)=>{for(let q=k,d;(d=await get(q))&&d.pagination?.hasMore&&n-->0;)q=k+'&after='+d.pagination.nextCursor};await all('/admin/accounts?limit=20',9);await all('/admin/offers/all?status=all&limit=20',20);await all('/admin/catalog/requests?status=all&limit=30',3);await all('/admin/catalog?limit=30',4);for(const x of w.warehouses)await all(`/admin/products?warehouseId=${x.id}&limit=30`,2);
 const m=await get('/admin/complaints?limit=20');details=(m.complaints||[]).map(x=>'/admin/complaints/'+x.id);}
else{for(const s of ['','status=pending&','status=confirmed&','status=out_for_delivery&','status=delivered&','status=cancelled&']){let k=`/warehouse/orders?${s}limit=20`,p;for(;;){p=await get(k);if(!p)break;for(const o of p.orders||[])details.push('/warehouse/orders/'+o.id);const nx=p.pagination?.nextCursor||p.nextCursor;if(!nx)break;k=`/warehouse/orders?${s}limit=20&after=${encodeURIComponent(nx)}`;if(mine[k])break}}
 details=[...new Set(details)];
 details.push(...((await get('/warehouse/returns?limit=15')).returns||[]).map(x=>'/warehouse/returns/'+(x.id||x._id)),...((await get('/warehouse/complaints?limit=15')).complaints||[]).map(x=>'/warehouse/complaints/'+x.id),...((await get('/warehouse/reps')).reps||[]).map(x=>'/warehouse/reps/'+x.id));}
if(!adm)for(const x of (await get('/warehouse/returns?status=pending&limit=15')).returns||[])await get(`/warehouse/returns/${x.id}/credit-preview`);
await lim(tabs,4,async p=>{const g=await c.newPage();const U='http://127.0.0.1:5182'+p;try{await g.goto(U,{waitUntil:'networkidle',timeout:15000});
 if(adm){const f=g.locator('.adm-pills button, .switchboard-tabs button, .warehouse-access-list button');for(let i=0;i<Math.min(await f.count(),12);i++){await f.nth(i).click({timeout:900}).catch(()=>{});await g.waitForTimeout(350)}await g.goto(U,{waitUntil:'networkidle'})}
 const labels=await g.evaluate(()=>[...document.querySelectorAll('#root button')].filter(x=>!x.closest('aside,nav.adm-nav,header')&&x.offsetParent).map(x=>x.innerText.trim()));
 for(const t of [...new Set(labels)].filter(t=>t&&t.length<26&&!BAD.test(t)).slice(0,14)){await g.getByRole('button',{name:t,exact:true}).first().click({timeout:600}).catch(()=>{});await g.waitForTimeout(250);await g.keyboard.press('Escape');if(new URL(g.url()).pathname!==p)await g.goto(U,{waitUntil:'networkidle'})}
 const n=await g.locator('#root select').count();for(let i=0;i<Math.min(n,4);i++){const s=g.locator('#root select').nth(i);const vs=await s.evaluate(x=>[...x.options].map(o=>o.value)).catch(()=>[]);if(vs.length>10)continue;for(const v of [...vs,vs[0]]){await s.selectOption(v,{timeout:500}).catch(()=>{});await g.waitForTimeout(200)}}
 }catch(e){console.log(p,e.message.slice(0,90))}await g.close()});
await lim(details,5,async p=>{const g=await c.newPage();await g.goto('http://127.0.0.1:5182'+p,{waitUntil:'networkidle',timeout:15000}).catch(e=>console.log(p,e.message.slice(0,60)));await g.close()});
await b.close();fs.writeFileSync(`fx_${only}.json`,JSON.stringify(mine));console.log(only,Object.keys(mine).length,JSON.stringify(mine).length,'details',details.length,'\n'+[...bad].slice(0,12).join('\n'));
console.log(Object.keys(mine).filter(k=>!/orders\/[0-9a-f]{24}/.test(k)).map(k=>k.replace(/[0-9a-f]{24}/g,'ID')).filter((k,i,a)=>a.indexOf(k)===i).join(' | '));})()
