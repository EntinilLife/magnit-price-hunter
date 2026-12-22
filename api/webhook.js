import {addChat,getStores,setStores,addAllowedUser,removeAllowedUser,getAllowedUsers,getJson,setJson} from "../lib/storage.js";
import {findStoreByAddress,scanStore} from "../lib/magnit.js";
import {waitUntil} from "@vercel/functions";

async function telegram(method,body){
 const r=await fetch("https://api.telegram.org/bot"+process.env.TELEGRAM_BOT_TOKEN+"/"+method,{
  method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(3000)
 });
 const d=await r.json();
 if(!d.ok)throw new Error(d.description||"Telegram API error");
 return d;
}
const MAIN_KEYBOARD={keyboard:[[{text:"🏷 Дешёвые товары"},{text:"🔥 Выгодные товары"}],[{text:"🏪 Мои магазины"}],[{text:"➕ Добавить магазин"},{text:"🗑 Удалить магазин"}],[{text:"🆔 Мой ID"},{text:"❓ Помощь"}]],resize_keyboard:true,is_persistent:true,input_field_placeholder:"Выбери действие в меню"};
function splitTelegramText(value,max=3500){
 const text=String(value??"");
 const chunks=[];
 let current="";
 for(const line of text.split("\\n")){
  const parts=Array.from(line);
  if(parts.length>max){
   if(current){chunks.push(current);current="";}
   while(parts.length)chunks.push(parts.splice(0,max).join(""));
   continue;
  }
  const candidate=current?current+"\\n"+line:line;
  if(Array.from(candidate).length>max){if(current)chunks.push(current);current=line;}
  else current=candidate;
 }
 if(current||!chunks.length)chunks.push(current||" ");
 return chunks;
}
async function say(chatId,text,extra={}){
 const chunks=splitTelegramText(text);
 const results=[];
 for(const chunk of chunks){
  results.push(await telegram("sendMessage",{chat_id:chatId,text:chunk,disable_web_page_preview:true,reply_markup:MAIN_KEYBOARD,...extra}));
 }
 return results;
}
function isAdmin(user){
 const configured=(process.env.ADMIN_TELEGRAM_USERNAME||"").replace(/^@/,"").toLowerCase();
 return !!configured&&String(user?.username||"").toLowerCase()===configured;
}
function parseCommand(message){
 const raw=String(message?.text??message?.caption??"");
 const trimmed=raw.trim();
 const entity=(message?.entities||message?.caption_entities||[]).find(e=>e.type==="bot_command"&&e.offset===0);
 const token=entity?raw.slice(0,entity.length):(trimmed.match(/^\/[^\s]+/)||[])[0]||"";
 return {
  raw, text:trimmed,
  command:token?token.slice(1).split("@")[0].toLowerCase():"",
  args:token?raw.slice(token.length).trim():""
 };
}


function help(admin){
 return "🛒 Магнит Хантер\n\n/add Москва, улица Ленина, 10 — добавить магазин\n/stores — список магазинов\n/delete 1 — удалить магазин\n/scan — подсказка по проверке\n/cheap — ТОП-30 самых дешёвых товаров во всех магазинах\n/profitable — ТОП-30 самых выгодных товаров со скидкой от 70% или ценой до 1 ₽\n/id — мой Telegram ID\n/help — помощь"+(admin?"\n/admin — панель администратора":"")+"\n\nИщу товары за 1 ₽ и скидки от 70% в основном каталоге выбранного магазина.";
}
export default async function handler(req,res){
 if(req.method==="GET")return res.status(200).send("Magnit Hunter webhook ready");
 if(req.method!=="POST")return res.status(405).send("Method Not Allowed");
 if(!process.env.TELEGRAM_BOT_TOKEN||!process.env.UPSTASH_REDIS_REST_URL||!process.env.UPSTASH_REDIS_REST_TOKEN)return res.status(500).send("Bot/storage is not configured");
 const secret=process.env.TELEGRAM_WEBHOOK_SECRET;
 if(secret&&req.headers["x-telegram-bot-api-secret-token"]!==secret)return res.status(401).send("Unauthorized");
 let stage="read_update";
 try{
  const callback=req.body?.callback_query;
  const m=req.body?.message||callback?.message,chatId=m?.chat?.id,user=req.body?.message?.from||callback?.from;
  let {text,command,args}=parseCommand(m);
  if(callback){
   text=String(callback.data||"");
   const shopMatch=text.match(/^shop:(\d+):(\d+)$/);
   if(shopMatch){command="shopresult";args=shopMatch[1]+":"+shopMatch[2];}
  }
  const buttons={"🏷 Дешёвые товары":"cheap","🔥 Выгодные товары":"profitable","🏪 Мои магазины":"stores","➕ Добавить магазин":"add","🗑 Удалить магазин":"delete","🆔 Мой ID":"id","❓ Помощь":"help"};
  if(!command&&buttons[text]){command=buttons[text];args="";}
  const deleteButton=text.match(/^🗑 Удалить магазин (\d+)$/);
  if(!command&&deleteButton){command="delete";args=deleteButton[1];}
  if(!chatId||!text)return res.status(200).send("OK");
  const admin=isAdmin(user),userId=String(user?.id||chatId);
  stage="check_access";
  const allowedUsers=admin?await addAllowedUser(userId):await getAllowedUsers();
  if(!admin&&!allowedUsers.includes(userId)){
   stage="send_access_denied";
   await say(chatId,"🔒 Доступ закрыт. Попроси администратора добавить твой Telegram ID: "+userId);
   return res.status(200).send("OK");
  }
  const pendingKey="pending_add:"+chatId;
  if(command==="shopresult"){
   stage="answer_shop_button";
   await telegram("answerCallbackQuery",{callback_query_id:callback.id});
   const [jobId,indexText]=args.split(":");
   stage="load_shop_results";
   const result=await getJson("cheap_result:"+chatId+":"+jobId,null);
   const index=Number(indexText),entry=result&&result.expiresAt>Date.now()&&Array.isArray(result.stores)?result.stores[index]:null;
   if(!entry){
    stage="send_reply";await say(chatId,"⌛ Список предложений уже устарел. Запусти новую проверку кнопкой «Выгодные товары».");
   }else{
    const lines=entry.products.map((p,i)=>{
     const promo=p.oldPrice&&p.oldPrice>p.price?" (было "+p.oldPrice.toFixed(2)+" ₽, скидка "+(p.discount||0)+"%)":"";
     return (i+1)+". "+p.name+" — "+p.price.toFixed(2)+" ₽"+promo;
    });
    stage="send_shop_products";
    await say(chatId,"🏪 ТОВАРЫ ИЗ ЭТОГО МАГАЗИНА\n📍 "+entry.storeAddress+"\nКод магазина: "+entry.storeCode+"\n\n"+lines.join("\n"));
   }
  }else if(command==="cancel"){
   stage="cancel_pending";await setJson(pendingKey,null);
   stage="send_reply";await say(chatId,"Добавление магазина отменено.");
  }else if(!command){
   stage="read_pending";
   const pending=await getJson(pendingKey,null);
   if(!pending){
    stage="send_reply";await say(chatId,"Чтобы добавить магазин, сначала отправь /add, затем пришли адрес отдельным сообщением. Для списка магазинов — /stores.");
   }else if(pending.userId!==userId){
    stage="send_reply";await say(chatId,"Добавление начал другой пользователь этого чата. Попроси его прислать адрес или отменить запрос командой /cancel.");
   }else if(Date.now()-pending.createdAt>=10*60*1000){
    stage="clear_expired";await setJson(pendingKey,null);
    stage="send_reply";await say(chatId,"Запрос на добавление магазина истёк. Отправь /add ещё раз.");
   }else{
    stage="find_store";const store=await findStoreByAddress(text);
    stage="read_stores";const stores=await getStores(chatId);
    if(stores.some(s=>s.storeCode===store.storeCode)){
     stage="send_reply";await say(chatId,"Магазин уже добавлен: "+store.address);
    }else{
     stores.push(store);
     stage="save_store";await setStores(chatId,stores);
     stage="track_chat";await addChat(chatId);
     stage="clear_pending";await setJson(pendingKey,null);
     stage="send_reply";await say(chatId,"✅ Магазин добавлен:\n"+store.address+"\nКод: "+store.storeCode+"\nТип каталога: "+(store.storeType||"express"));
    }
   }
  }else if(command==="admin"){
   if(!admin){stage="send_reply";await say(chatId,"⛔ Эта команда доступна только администратору.");return res.status(200).send("OK");}
   stage="send_reply";
   await say(chatId,"🛡 Админ-панель Магнит Хантер\n\n/allow 123456789 — разрешить доступ по Telegram ID\n/revoke 123456789 — закрыть доступ\n/users — список пользователей\n\nУзнать свой ID можно командой /id.");
  }else if(command==="id"){
   stage="send_reply";await say(chatId,"Твой Telegram ID: "+userId);
  }else if(command==="allow"){
   if(!admin){stage="send_reply";await say(chatId,"⛔ Только администратор может выдавать доступ.");return res.status(200).send("OK");}
   if(!/^\d+$/.test(args)){stage="send_reply";await say(chatId,"Формат: /allow 123456789");return res.status(200).send("OK");}
   stage="allow_user";const users=await addAllowedUser(args);
   stage="send_reply";await say(chatId,"✅ Доступ разрешён для ID "+args+". Всего допущено: "+users.length);
  }else if(command==="revoke"){
   if(!admin){stage="send_reply";await say(chatId,"⛔ Только администратор может отзывать доступ.");return res.status(200).send("OK");}
   if(!/^\d+$/.test(args)){stage="send_reply";await say(chatId,"Формат: /revoke 123456789");return res.status(200).send("OK");}
   if(args===userId){stage="send_reply";await say(chatId,"Нельзя удалить собственный доступ администратора.");return res.status(200).send("OK");}
   stage="revoke_user";const users=await removeAllowedUser(args);
   stage="send_reply";await say(chatId,"🚫 Доступ отозван для ID "+args+". Осталось допущено: "+users.length);
  }else if(command==="users"){
   if(!admin){stage="send_reply";await say(chatId,"⛔ Список пользователей доступен только администратору.");return res.status(200).send("OK");}
   stage="read_users";const users=await getAllowedUsers();
   stage="send_reply";await say(chatId,users.length?"👥 Допущенные Telegram ID:\n"+users.map((id,i)=>(i+1)+". "+id).join("\n"):"Список пользователей пуст.");
  }else if(command==="start"||command==="help"){
   stage="send_reply";await say(chatId,help(admin));
  }else if(command==="add"){
   if(!args){
    stage="save_pending";await setJson(pendingKey,{userId,createdAt:Date.now()});
    stage="send_reply";await say(chatId,"📍 Пришли следующим сообщением полный адрес магазина. Например: Московская обл, Солнечногорск, деревня Кривцово, строение 22А. Для отмены отправь /cancel.");
   }else{
    stage="find_store";const store=await findStoreByAddress(args);
    stage="read_stores";const stores=await getStores(chatId);
    if(stores.some(s=>s.storeCode===store.storeCode)){
     stage="send_reply";await say(chatId,"Магазин уже добавлен: "+store.address);
    }else{
     stores.push(store);
     stage="save_store";await setStores(chatId,stores);
     stage="track_chat";await addChat(chatId);
     stage="send_reply";await say(chatId,"✅ Магазин добавлен:\n"+store.address+"\nКод: "+store.storeCode+"\nТип каталога: "+(store.storeType||"express"));
    }
   }
  }else if(command==="cheap"||command==="top"||command==="profitable"||command==="deals"){
   stage="read_stores_for_cheap";
   const stores=await getStores(chatId);
   if(!stores.length){stage="send_reply";await say(chatId,"Сначала добавь магазины через меню «Добавить магазин».");}
   else{
    const mode=(command==="profitable"||command==="deals")?"profitable":"cheap";
    const activeKey="cheap_active:"+chatId;
    const activeId=await getJson(activeKey,null);
    const activeJob=activeId?await getJson("cheap_job:"+chatId+":"+activeId,null):null;
    if(activeJob&&activeJob.status==="running"){
     stage="send_reply";await say(chatId,"⏳ Проверка уже выполняется: "+activeJob.index+" из "+activeJob.stores.length+" магазинов. Повторно запускать её не нужно.");
    }else{
     const jobId=String(Date.now());
     const job={status:"running",mode,chatId:String(chatId),stores,index:0,products:[],scanned:0,categories:0,errors:[],startedAt:Date.now()};
     stage="save_cheap_job";await setJson("cheap_job:"+chatId+":"+jobId,job);await setJson(activeKey,jobId);
     stage="schedule_cheap_worker";
     waitUntil(fetch("https://magnit-price-hunter-bot.vercel.app/api/cheap-worker",{method:"POST",headers:{"content-type":"application/json","authorization":"Bearer "+process.env.CRON_SECRET},body:JSON.stringify({chatId:String(chatId),jobId})}).then(async r=>{if(!r.ok)throw new Error("worker HTTP "+r.status);}).catch(async e=>{console.error("[cheap] worker kickoff failed: "+e.message);await say(chatId,"❌ Не удалось запустить проверку. Проверь CRON_SECRET в настройках Vercel.");}));
     stage="send_reply";await say(chatId,(mode==="profitable"?"🔥 Запустил поиск выгодных товаров (скидка от 70% или цена до 1 ₽) по ":"🔎 Запустил поиск самых дешёвых товаров по ")+stores.length+" магазинам. Проверка сохранит прогресс и пришлёт отдельный ТОП-30.");
    }
   }
  }else if(command==="cheapstatus"){
   stage="read_cheap_status";
   const activeId=await getJson("cheap_active:"+chatId,null);
   const job=activeId?await getJson("cheap_job:"+chatId+":"+activeId,null):null;
   stage="send_reply";
   await say(chatId,job&&job.status==="running"?"⏳ Проверено "+job.index+" из "+job.stores.length+" магазинов. Найдено товаров: "+job.scanned+".":"Сейчас активной проверки нет. Нажми «Дешёвые товары», чтобы запустить проверку всего текущего списка.");
  }else if(command==="stores"){
   stage="read_stores";const stores=await getStores(chatId);
   stage="send_reply";await say(chatId,stores.length?stores.map((s,i)=>(i+1)+". "+s.address+" (код "+s.storeCode+")").join("\n"):"Магазинов пока нет. Добавь через /add адрес");
  }else if(command==="delete"){
   stage="read_stores";const stores=await getStores(chatId);
   if(!stores.length){stage="send_reply";await say(chatId,"Пока нечего удалять. Сначала добавь магазин через меню.");}
   else if(args){
    const n=Number(args)-1;
    if(!Number.isInteger(n)||n<0||n>=stores.length){stage="send_reply";await say(chatId,"Укажи номер из списка магазинов.");}
    else{const removed=stores.splice(n,1)[0];stage="save_stores";await setStores(chatId,stores);stage="send_reply";await say(chatId,"🗑 Удалён магазин: "+removed.address);}
   }else{
    const rows=stores.map((s,i)=>[{text:"🗑 Удалить магазин "+(i+1)}]);
    stage="send_reply";await say(chatId,"Выбери магазин, который нужно удалить:",{reply_markup:{keyboard:rows,resize_keyboard:true,is_persistent:true}});
   }
  }else if(command==="scan"){
   stage="send_reply";await say(chatId,"Проверка выполняется автоматически по расписанию. Частота зависит от тарифа Vercel.");
  }else{
   stage="send_reply";await say(chatId,"Неизвестная команда. Напиши /help.");
  }
  return res.status(200).send("OK");
 }catch(e){
  console.error("[webhook] stage="+stage+" error="+(e?.message||String(e)));
  const id=req.body?.message?.chat?.id;
  if(id){try{await say(id,"Не удалось выполнить запрос ("+stage+"): "+(e?.message||"неизвестная ошибка"));}catch(sendError){console.error("[webhook] reply_failed="+(sendError?.message||String(sendError)));}}
  return res.status(200).send("OK");
 }
}
