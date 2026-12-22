import {getJson,setJson,getChats} from "../lib/storage.js";
import {scanStore} from "../lib/magnit.js";

async function send(chatId,text){
 const chars=Array.from(String(text??""));
 const chunks=[];
 while(chars.length)chunks.push(chars.splice(0,3500).join(""));
 if(!chunks.length)chunks.push(" ");
 for(const chunk of chunks){
  const r=await fetch("https://api.telegram.org/bot"+process.env.TELEGRAM_BOT_TOKEN+"/sendMessage",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:chatId,text:chunk,disable_web_page_preview:true}),signal:AbortSignal.timeout(8000)});
  const d=await r.json();if(!d.ok)throw new Error(d.description||"Telegram send failed");
 }
}
async function processJob(chatId,jobId){
 const key="cheap_job:"+chatId+":"+jobId,activeKey="cheap_active:"+chatId;
 const job=await getJson(key,null);
 if(!job||job.status!=="running")return;
 const startedAt=Date.now();
 const STORE_SCAN_CONCURRENCY=2;
 const qualifies=p=>(p.price>=0&&p.price<=1)||(p.discount!=null&&p.discount>=70&&p.oldPrice!=null&&p.oldPrice>p.price);
 const rank=(a,b)=>job.mode==="profitable"?((b.discount||((b.price<=1)?100:0))-(a.discount||((a.price<=1)?100:0))||a.price-b.price):a.price-b.price||(b.discount||0)-(a.discount||0);
 while(job.index<job.stores.length&&Date.now()-startedAt<240000){
  const batchStart=job.index;
  const batch=job.stores.slice(batchStart,batchStart+STORE_SCAN_CONCURRENCY);
  const results=await Promise.all(batch.map(async store=>{
   if(!store)return {store,result:null,error:null};
   try{return {store,result:await scanStore(store),error:null};}
   catch(e){return {store,result:null,error:e?.message||String(e)};}
  }));
  for(const entry of results){
   const store=entry.store;
   if(entry.error&&/network error|timeout|timed out|fetch failed|ECONNRESET|EAI_AGAIN|ETIMEDOUT|Magnit API (?:429|5\d\d)|Redis network error/i.test(entry.error)){
    throw new Error("Временный сбой при проверке "+(store?.address||"магазина")+": "+entry.error);
   }
   if(!store){job.index++;continue;}
   let storeProducts=[];
   if(entry.error){
    job.errors.push(store.address+": "+entry.error);
   }else if(entry.result){
    const result=entry.result;
    job.scanned+=result.products.length;job.categories+=result.categoryCount||0;
    const storeQualifying=result.products.filter(qualifies);
    const offerProducts=storeQualifying.slice().sort(rank).slice(0,5);
    if(!Array.isArray(job.offerStores))job.offerStores=[];
    job.offerStores.push({storeAddress:store.address,storeCode:store.storeCode,products:offerProducts.map(p=>({...p,storeAddress:store.address,storeCode:store.storeCode}))});
    const eligible=job.mode==="profitable"?storeQualifying:result.products;
    storeProducts=eligible.slice().sort(rank).slice(0,5).map(p=>({...p,storeAddress:store.address,storeCode:store.storeCode}));
    for(const p of eligible)job.products.push({...p,storeAddress:store.address,storeCode:store.storeCode});
    job.products.sort(rank);
    if(job.products.length>30)job.products.length=30;
    const failed=(result.categoryStats||[]).filter(c=>c.error);
    if(failed.length)job.errors.push(store.address+": ошибки в "+failed.length+" категориях");
   }
   if(!Array.isArray(job.storeTops))job.storeTops=[];
   job.storeTops.push({storeAddress:store.address,storeCode:store.storeCode,products:storeProducts});
   job.index++;
  }
  await setJson(key,job);
  if(Math.floor(batchStart/5)<Math.floor(job.index/5))await send(chatId,"📊 Проверка: "+job.index+" из "+job.stores.length+" магазинов. Найдено товаров: "+job.scanned+".");
 }
 if(job.index<job.stores.length)return {pending:true};
 const unique=new Map();
 for(const p of job.products)unique.set(String(p.storeCode)+":"+String(p.id),p);
 const ranked=[...unique.values()].sort((a,b)=>job.mode==="profitable"?((b.discount||((b.price<=1)?100:0))-(a.discount||((a.price<=1)?100:0))||a.price-b.price):a.price-b.price||(b.discount||0)-(a.discount||0)).slice(0,30);
 if(!ranked.length)await send(chatId,job.errors.length?"Не удалось получить товары ни из одного магазина:\n"+job.errors.slice(0,8).join("\n"):"В выбранных магазинах товары не найдены.");
 else{
  const lines=ranked.map((p,i)=>{const promo=p.oldPrice&&p.oldPrice>p.price?" (было "+p.oldPrice.toFixed(2)+" ₽, скидка "+(p.discount||0)+"%)":"";return (i+1)+". "+p.name+" — "+p.price.toFixed(2)+" ₽"+promo+"\n   📍 "+p.storeAddress;});
  let message=(job.mode==="profitable"?"🔥 ТОП-"+ranked.length+" самых выгодных товаров (скидка от 70% или цена до 1 ₽)":"🏷 ТОП-"+ranked.length+" самых дешёвых товаров")+" по всем магазинам\nПроверено товаров: "+job.scanned+" · категорий: "+job.categories+" · магазинов: "+job.stores.length+(job.errors.length?" · ошибок: "+job.errors.length:"")+"\n\n";
  for(const line of lines){if((message+"\n"+line).length>3500){await send(chatId,message);message=line;}else message+=(message.endsWith("\n\n")?"":"\n\n")+line;}
  if(message)await send(chatId,message);
  if(job.errors.length)await send(chatId,"⚠️ Не все данные удалось получить:\n"+job.errors.slice(0,8).join("\n"));
 }
 const storeTops=Array.isArray(job.storeTops)?job.storeTops:[];
 if(storeTops.length){
  let report=(job.mode==="profitable"?"\n\n🔥 ОТДЕЛЬНЫЙ ТОП ПО КАЖДОМУ МАГАЗИНУ":"\n\n🏪 ОТДЕЛЬНЫЙ ТОП ПО КАЖДОМУ МАГАЗИНУ")+"\nВ каждом магазине — до 5 лучших позиций. Адрес указан полностью.\n";
  for(const entry of storeTops){
   const header="\n\n📍 "+entry.storeAddress+"\nКод магазина: "+entry.storeCode;
   const items=entry.products.length?entry.products.map((p,i)=>{const promo=p.oldPrice&&p.oldPrice>p.price?" (было "+p.oldPrice.toFixed(2)+" ₽, скидка "+(p.discount||0)+"%)":"";return (i+1)+". "+p.name+" — "+p.price.toFixed(2)+" ₽"+promo;}).join("\n"):"Подходящих товаров не найдено.";
   const block=header+"\n"+items;
   if((report+"\n"+block).length>3400){await send(chatId,report);report="🏪 ПРОДОЛЖЕНИЕ ТОПа по магазинам\n";}
   report+=block;
  }
  if(report.trim())await send(chatId,report);
 }
 const goodStores=(Array.isArray(job.offerStores)?job.offerStores:[]).filter(entry=>entry.products&&entry.products.length);
 if(goodStores.length){
  await setJson("cheap_result:"+chatId+":"+jobId,{expiresAt:Date.now()+7*24*60*60*1000,mode:job.mode,stores:goodStores});
  const pageSize=10;
  const pages=Math.ceil(goodStores.length/pageSize);
  for(let page=0;page<pages;page++){
   const slice=goodStores.slice(page*pageSize,(page+1)*pageSize);
   const buttons=slice.map((entry,offset)=>({text:"🏪 "+(page*pageSize+offset+1)+". "+String(entry.storeAddress||"Магазин").slice(0,36),callback_data:"shop:"+jobId+":"+(page*pageSize+offset)}));
   const keyboard=[];for(let i=0;i<buttons.length;i+=2)keyboard.push(buttons.slice(i,i+2));
   const label="🏬 Магазины с выгодными предложениями"+(pages>1?" · страница "+(page+1)+" из "+pages:"")+"\nНажми на магазин, чтобы получить только его товары:";
   const r=await fetch("https://api.telegram.org/bot"+process.env.TELEGRAM_BOT_TOKEN+"/sendMessage",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:chatId,text:label,reply_markup:{inline_keyboard:keyboard}}),signal:AbortSignal.timeout(8000)});
   const d=await r.json();if(!d.ok)throw new Error(d.description||"Не удалось отправить страницу кнопок магазинов");
  }
 }else{
  await send(chatId,"🏬 Магазинов с предложениями по критериям до 1 ₽ или скидка от 70% не найдено. Для поиска таких предложений запусти «Выгодные товары».");
 }
 job.status="done";job.finishedAt=Date.now();job.products=[];job.storeTops=[];job.offerStores=[];await setJson(key,job);await setJson(activeKey,null);
}
export default async function handler(req,res){
 if(req.method!=="POST")return res.status(405).send("Method Not Allowed");
 if(!process.env.CRON_SECRET||req.headers.authorization!=="Bearer "+process.env.CRON_SECRET)return res.status(401).send("Unauthorized");
 if(!process.env.TELEGRAM_BOT_TOKEN||!process.env.UPSTASH_REDIS_REST_URL||!process.env.UPSTASH_REDIS_REST_TOKEN)return res.status(500).send("Worker is not configured");
 let body=req.body;
 if(typeof body==="string"){try{body=JSON.parse(body)}catch{body={}}}
 const drainRequested=body?.drain===true||body?.drain==="true"||req.query?.drain==="true";
 if(!drainRequested)return res.status(400).json({ok:false,error:"drain:true required"});
 let currentChatId=null,currentJobId=null;
 try{
  const chats=await getChats();
  for(const chatId of chats){
   const activeId=await getJson("cheap_active:"+chatId,null);
   if(!activeId)continue;
   const key="cheap_job:"+chatId+":"+activeId;
   const job=await getJson(key,null);
   if(!job||job.status!=="running")continue;
   currentChatId=String(chatId);currentJobId=String(activeId);
   await processJob(currentChatId,currentJobId);
   const latest=await getJson(key,null);
   return res.status(200).json({ok:true,pending:latest?.status==="running"});
  }
  return res.status(200).json({ok:true,pending:false});
 }catch(e){
  console.error("[cheap-worker] "+(e?.message||String(e)));
  const retryable=/network error|timeout|timed out|fetch failed|ECONNRESET|EAI_AGAIN|ETIMEDOUT|Magnit API (?:429|5\d\d)|Redis/i.test(e?.message||"");
  if(retryable){
   return res.status(503).json({ok:false,retryable:true,pending:true,error:e?.message||"temporary network error"});
  }
  if(currentChatId&&currentJobId){
   try{
    const key="cheap_job:"+currentChatId+":"+currentJobId;
    const job=await getJson(key,null);
    if(job){job.status="failed";job.error=e?.message||String(e);await setJson(key,job);}
    await setJson("cheap_active:"+currentChatId,null);
    await send(currentChatId,"❌ Проверка остановилась: "+(e?.message||"ошибка worker")+". Запусти её повторно кнопкой «Дешёвые товары».");
   }catch(cleanupError){console.error("[cheap-worker] cleanup failed: "+(cleanupError?.message||String(cleanupError)));}
  }
  return res.status(500).json({ok:false,error:e?.message||"worker failed"});
 }
}
