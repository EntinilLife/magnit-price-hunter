import {addChat,getStores,setStores,addAllowedUser,removeAllowedUser,getAllowedUsers,getJson,setJson} from "../lib/storage.js";
import {findStoreByAddress} from "../lib/magnit.js";
async function telegram(method,body){
 const r=await fetch("https://api.telegram.org/bot"+process.env.TELEGRAM_BOT_TOKEN+"/"+method,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
 const d=await r.json();if(!d.ok)throw new Error(d.description||"Telegram API error");return d;
}
async function say(chatId,text){return telegram("sendMessage",{chat_id:chatId,text,disable_web_page_preview:true});}
function isAdmin(user){
 const configured=(process.env.ADMIN_TELEGRAM_USERNAME||"").replace(/^@/,"").toLowerCase();
 return !!configured&&String(user?.username||"").toLowerCase()===configured;
}
export default async function handler(req,res){
 if(req.method==="GET")return res.status(200).send("Magnit Hunter webhook ready");
 if(req.method!=="POST")return res.status(405).send("Method Not Allowed");
 if(!process.env.TELEGRAM_BOT_TOKEN||!process.env.UPSTASH_REDIS_REST_URL||!process.env.UPSTASH_REDIS_REST_TOKEN)return res.status(500).send("Bot/storage is not configured");
 const secret=process.env.TELEGRAM_WEBHOOK_SECRET;
 if(secret&&req.headers["x-telegram-bot-api-secret-token"]!==secret)return res.status(401).send("Unauthorized");
 try{
  const m=req.body?.message,chatId=m?.chat?.id,user=m?.from;
  const rawText=String(m?.text??m?.caption??"");
  const text=rawText.trim();
  const botCommandEntity=(m?.entities||[]).find(e=>e.type==="bot_command"&&e.offset===0);
  const commandToken=botCommandEntity?rawText.slice(0,botCommandEntity.length):(text.match(/^\/[^\s]+/)||[])[0]||"";
  const command=commandToken?commandToken.slice(1).split("@")[0].toLowerCase():"";
  if(!chatId||!text)return res.status(200).send("OK");
  const admin=isAdmin(user),userId=String(user?.id||chatId);
  if(admin)await addAllowedUser(userId);
  const allowed=(await getAllowedUsers()).includes(userId);
  if(!admin&&!allowed){
   await say(chatId,"🔒 Доступ закрыт. Попроси администратора добавить твой Telegram ID: "+userId);
   return res.status(200).send("OK");
  }
  await addChat(chatId);
  const pendingKey="pending_add:"+chatId;
  if(command==="cancel"){
   await setJson(pendingKey,null);
   await say(chatId,"Добавление магазина отменено.");
  }else if(!command){
   const pending=await getJson(pendingKey,null);
   if(pending&&pending.userId===userId&&Date.now()-pending.createdAt<10*60*1000){
    await setJson(pendingKey,null);
    const store=await findStoreByAddress(text),stores=await getStores(chatId);
    if(stores.some(s=>s.storeCode===store.storeCode))return await say(chatId,"Магазин уже добавлен: "+store.address);
    stores.push(store);await setStores(chatId,stores);
    await say(chatId,"✅ Магазин добавлен:\n"+store.address+"\nКод: "+store.storeCode+"\nТип каталога: "+(store.storeType||"express"));
   }
  }else if(text==="/admin"||text==="/admin help"){
   if(!admin)return await say(chatId,"⛔ Эта команда доступна только администратору.");
   await say(chatId,"🛡 Админ-панель Магнит Хантер\n\n/allow 123456789 — разрешить доступ по Telegram ID\n/revoke 123456789 — закрыть доступ\n/users — список пользователей\n\nУзнать свой ID пользователь может командой /id.");
  }else if(text==="/id"){
   await say(chatId,"Твой Telegram ID: "+userId);
  }else if(text.startsWith("/allow")){
   if(!admin)return await say(chatId,"⛔ Только администратор может выдавать доступ.");
   const target=text.split(/\s+/)[1];
   if(!target||!/^\d+$/.test(target))return await say(chatId,"Формат: /allow 123456789");
   const users=await addAllowedUser(target);
   await say(chatId,"✅ Доступ разрешён для ID "+target+". Всего допущено: "+users.length);
  }else if(text.startsWith("/revoke")){
   if(!admin)return await say(chatId,"⛔ Только администратор может отзывать доступ.");
   const target=text.split(/\s+/)[1];
   if(!target||!/^\d+$/.test(target))return await say(chatId,"Формат: /revoke 123456789");
   if(target===userId)return await say(chatId,"Нельзя удалить собственный доступ администратора.");
   const users=await removeAllowedUser(target);
   await say(chatId,"🚫 Доступ отозван для ID "+target+". Осталось допущено: "+users.length);
  }else if(text==="/users"){
   if(!admin)return await say(chatId,"⛔ Список пользователей доступен только администратору.");
   const users=await getAllowedUsers();
   await say(chatId,users.length?"👥 Допущенные Telegram ID:\n"+users.map((id,i)=>(i+1)+". "+id).join("\n"):"Список пользователей пуст.");
  }else if(text==="/start"||text==="/help"){
   await say(chatId,"🛒 Магнит Хантер\n\n/add Москва, улица Ленина, 10 — добавить магазин\n/stores — список магазинов\n/delete 1 — удалить магазин\n/scan — подсказка по проверке\n/id — мой Telegram ID\n/help — помощь"+(admin?"\n/admin — панель администратора":"")+"\n\nИщу товары за 1 ₽ и скидки от 70% в основном каталоге выбранного магазина.");
  }else if(command==="add"){
   const address=commandToken?rawText.slice(commandToken.length).replace(/^[\s\u200B\uFEFF]+/u,"").trim():"";
   if(!address){
    await setJson(pendingKey,{userId,createdAt:Date.now()});
    return await say(chatId,"📍 Пришли следующим сообщением полный адрес магазина. Например: Московская обл, Солнечногорск, деревня Кривцово, строение 22А. Для отмены отправь /cancel.");
   }
   const store=await findStoreByAddress(address),stores=await getStores(chatId);
   if(stores.some(s=>s.storeCode===store.storeCode))return await say(chatId,"Магазин уже добавлен: "+store.address);
   stores.push(store);await setStores(chatId,stores);
   await say(chatId,"✅ Магазин добавлен:\n"+store.address+"\nКод: "+store.storeCode+"\nТип каталога: "+(store.storeType||"express"));
  }else if(text==="/stores"){
   const stores=await getStores(chatId);
   await say(chatId,stores.length?stores.map((s,i)=>(i+1)+". "+s.address+" (код "+s.storeCode+")").join("\n"):"Магазинов пока нет. Добавь через /add адрес");
  }else if(text.startsWith("/delete")){
   const i=Number(text.split(/\s+/)[1])-1,stores=await getStores(chatId);
   if(!Number.isInteger(i)||i<0||i>=stores.length)return await say(chatId,"Укажи номер из /stores. Например /delete 1");
   const removed=stores.splice(i,1)[0];await setStores(chatId,stores);await say(chatId,"Удалён магазин: "+removed.address);
  }else if(text==="/scan"){
   await say(chatId,"Проверка выполняется автоматически по расписанию. Частота зависит от тарифа Vercel: на Hobby — раз в сутки, на Pro/Enterprise можно настроить чаще.");
  }else await say(chatId,"Неизвестная команда. Напиши /help.");
  return res.status(200).send("OK");
 }catch(e){
  console.error(e);const id=req.body?.message?.chat?.id;
  if(id){try{await say(id,"Ошибка: "+e.message)}catch{}}
  return res.status(200).send("OK");
 }
}
