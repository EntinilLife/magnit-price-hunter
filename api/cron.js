import {getChats,getStores,getSeen,setSeen,getAllowedUsers} from "../lib/storage.js";
import {scanStore,searchStoreProducts,getProductStoreDetails} from "../lib/magnit.js";
async function send(chatId,text){
 const r=await fetch("https://api.telegram.org/bot"+process.env.TELEGRAM_BOT_TOKEN+"/sendMessage",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({chat_id:chatId,text,disable_web_page_preview:true})});
 const d=await r.json();if(!d.ok)throw new Error(d.description||"Telegram send failed");
}
export default async function handler(req,res){
 if(req.method!=="GET"&&req.method!=="POST")return res.status(405).send("Method Not Allowed");
 if(!process.env.CRON_SECRET||req.headers.authorization!=="Bearer "+process.env.CRON_SECRET)return res.status(401).send("Unauthorized");
 if(!process.env.TELEGRAM_BOT_TOKEN)return res.status(500).send("Telegram token missing");
 const stats={chats:0,stores:0,categoryCount:0,pagesScanned:0,reconciliationPages:0,products:0,alerts:0,categoryDetails:[],storeSummaries:[],errors:[]};
 try{
  const allowed=new Set(await getAllowedUsers());
  const chats=(await getChats()).filter(id=>allowed.has(String(id)));
  stats.chats=chats.length;
  for(const chatId of chats){
   for(const store of await getStores(chatId)){
    stats.stores++;
    try{
     const result=await scanStore(store);
     stats.categoryCount+=result.categoryCount||0;
     stats.pagesScanned+=result.pagesScanned||0;
     stats.reconciliationPages+=result.reconciliationPages||0;
     stats.products+=result.products.length;
     const sortedProducts=[...result.products].sort((a,b)=>a.price-b.price);
     const lowPriceProducts=sortedProducts.filter(p=>p.price>=0&&p.price<=1).map(p=>({name:p.name,price:p.price}));
     let mayonnaiseSearch={term:"майонез",totalCount:null,returned:0,products:[],error:null};
     try{
      const found=await searchStoreProducts(store,"майонез");
      mayonnaiseSearch={term:found.term,totalCount:found.totalCount,returned:found.returned,products:found.products.map(p=>({name:p.name,price:p.price})),error:null};
     }catch(e){mayonnaiseSearch.error=e.message;}
     let specificProductCheck={productId:"1000422623",storeCode:String(store.storeCode),storeType:store.storeType||"express",catalogType:"2",data:null,error:null};
     try{specificProductCheck.data=await getProductStoreDetails(store,"1000422623");}catch(e){specificProductCheck.error=e.message;}
     stats.storeSummaries.push({store:store.address,productsScanned:result.products.length,minPrice:sortedProducts.length?sortedProducts[0].price:null,cheapestProduct:sortedProducts.length?{name:sortedProducts[0].name,price:sortedProducts[0].price}:null,lowPriceCount:lowPriceProducts.length,lowPriceProducts,mayonnaiseSearch,specificProductCheck});
     for(const c of result.categoryStats||[]){stats.categoryDetails.push({store:store.address,...c});if(c.error)stats.errors.push(store.address+" / "+c.name+": "+c.error);}
     for(const p of result.products){
      const qualifies=(p.price>=0&&p.price<=1)||(p.discount!=null&&p.discount>=70&&p.oldPrice!=null&&p.oldPrice>p.price);
      if(!qualifies)continue;
      const signature={price:p.price,oldPrice:p.oldPrice,discount:p.discount};
      const prev=await getSeen(chatId,store.storeCode,p.id);
      if(prev&&prev.price===signature.price&&prev.oldPrice===signature.oldPrice&&prev.discount===signature.discount)continue;
      const price=p.price<=1?"Цена: "+p.price.toFixed(2)+" ₽":"Цена: "+p.price.toFixed(2)+" ₽ (было "+p.oldPrice.toFixed(2)+" ₽, скидка "+p.discount+"%)";
      await send(chatId,"🔥 "+(prev?"Изменение цены":"НАЙДЕНА ВЫГОДА")+"\\n"+p.name+"\\n"+price+"\\nМагазин: "+store.address+"\\n"+p.url);
      await setSeen(chatId,store.storeCode,p.id,signature);stats.alerts++;
     }
    }catch(e){stats.errors.push(store.address+": "+e.message);}
   }
  }
  return res.status(200).json({ok:true,...stats});
 }catch(e){return res.status(500).json({ok:false,error:e.message,...stats});}
}
