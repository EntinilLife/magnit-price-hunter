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
const MAIN_KEYBOARD={keyboard:[[{text:"🏷 Дешёвые товары"},{text:"🏪 Мои магазины"}],[{text:"➕ Добавить магазин"},{text:"🗑 Удалить магазин"}],[{text:"🆔 Мой ID"},{text:"❓ Помощь"}]],resize_keyboard:true,is_persistent:true,input_field_placeholder:"Выбери действие в меню"};
async function say(chatId,text,extra={}){return telegram("sendMessage",{chat_id:chatId,text,disable_web_page_preview:true,reply_markup:MAIN_KEYBOARD,...extra});}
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

async function runCheapReport(chatId,stores){
 const all=[],errors=[];
 let scanned=0,categories=0;
 for(const store of stores){
  try{
   const result=await scanStore(store);
   scanned+=result.products.length;
   categories+=result.categoryCount||0;
   for(const p of result.products)all.push({...p,storeAddress:store.address,storeCode:store.storeCode});
   const failed=(result.categoryStats||[]).filter(c=>c.error);
   if(failed.length)errors.push(store.address+": ошибки в "+failed.length+" категориях");
  }catch(e){errors.push(store.address+": "+(e?.message||String(e)));}
 }
 const unique=new Map();
 for(const p of all)unique.set(String(p.storeCode)+":"+String(p.id),p);
 const ranked=[...unique.values()].sort((a,b)=>a.price-b.price||(b.discount||0)-(a.discount||0)).slice(0,30);
 if(!ranked.length){
  await say(chatId,errors.length?"Не удалось получить товары ни из одного магазина:\n"+errors.slice(0,8).join("\n"):"В выбранных магазинах товары не найдены.");
  return;
 }
 const lines=ranked.map((p,i)=>{
  const promo=p.oldPrice&&p.oldPrice>p.price?" (было "+p.oldPrice.toFixed(2)+" ₽, скидка "+(p.discount||0)+"%)":"";
  return (i+1)+". "+p.name+" — "+p.price.toFixed(2)+" ₽"+promo+"\n   📍 "+p.storeAddress;
 });
 const header="🏷 ТОП-"+ranked.length+" самых дешёвых товаров по всем магазинам\nПроверено товаров: "+scanned+" · категорий: "+categories+" · магазинов: "+stores.length+(errors.length?" · ошибок: "+errors.length:"")+"\n\n";
 let message=header;
 for(const line of lines){
  if((message+"\n"+line).length>3500){await say(chatId,message);message=line;}
  else message+=(message===header?"":"\n\n")+line;
 }
 if(message)await say(chatId,message);
 if(errors.length)await say(chatId,"⚠️ Не все данные удалось получить:\n"+errors.slice(0,8).join("\n"));
}

function help(admin){
 return "🛒 Магнит Хантер\n\n/add Москва, улица Ленина, 10 — добавить магазин\n/stores — список магазинов\n/delete 1 — удалить магазин\n/scan — подсказка по проверке\n/cheap — ТОП-30 самых дешёвых товаров во всех магазинах\n/id — мой Telegram ID\n/help — помощь"+(admin?"\n/admin — панель администратора":"")+"\n\nИщу товары за 1 ₽ и скидки от 70% в основном каталоге выбранного магазина.";
}
export default async function handler(req,res){
 if(req.method==="GET")return res.status(200).send("Magnit Hunter webhook ready");
 if(req.method!=="POST")return res.status(405).send("Method Not Allowed");
 if(!process.env.TELEGRAM_BOT_TOKEN||!process.env.UPSTASH_REDIS_REST_URL||!process.env.UPSTASH_REDIS_REST_TOKEN)return res.status(500).send("Bot/storage is not configured");
 const secret=process.env.TELEGRAM_WEBHOOK_SECRET;
 if(secret&&req.headers["x-telegram-bot-api-secret-token"]!==secret)return res.status(401).send("Unauthorized");
 let stage="read_update";
 try{
  const m=req.body?.message,chatId=m?.chat?.id,user=m?.from;
  let {text,command,args}=parseCommand(m);
  const buttons={"🏷 Дешёвые товары":"cheap","🏪 Мои магазины":"stores","➕ Добавить магазин":"add","🗑 Удалить магазин":"delete","🆔 Мой ID":"id","❓ Помощь":"help"};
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
  if(command==="cancel"){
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
  }else if(command==="cheap"||command==="top"){
   stage="read_stores_for_cheap";
   const stores=await getStores(chatId);
   if(!stores.length){stage="send_reply";await say(chatId,"Сначала добавь магазины командой /add. Посмотреть список: /stores.");}
   else{
    stage="schedule_cheap_scan";
    waitUntil(runCheapReport(chatId,stores).catch(async e=>{
     console.error("[cheap] background scan failed: "+(e?.message||String(e)));
     try{await say(chatId,"Не удалось завершить общий поиск дешёвых товаров: "+(e?.message||"неизвестная ошибка"));}catch(sendError){console.error("[cheap] notify failed: "+(sendError?.message||String(sendError)));}
    }));
    stage="send_reply";
    await say(chatId,"🔎 Запустил поиск по всем "+stores.length+" добавленным магазинам. Просканирую каталог «В магазине» и пришлю общий ТОП-30 по возрастанию цены отдельным сообщением. Это может занять несколько минут.");
   }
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
