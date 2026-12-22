const ROOT = "https://magnit.ru";
// Magnit web catalog type 2 is used for the physical "В магазине" assortment.
const IN_STORE_CATALOG_TYPE = "2";
const IN_STORE_STORE_TYPE = "express";
const HEADERS = { accept:"application/json, text/plain, */*", "content-type":"application/json", "x-client-name":"magnit", "x-device-platform":"Web", "x-new-magnit":"true", origin:ROOT, referer:ROOT+"/" };
async function api(path, method="GET", body) {
 let lastError;
 for(let attempt=0;attempt<4;attempt++){
  try {
   const r=await fetch(ROOT+path,{method,headers:HEADERS,body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(18000)});
   const raw=await r.text();
   if(!r.ok){
    const error=new Error("Magnit API "+r.status+" at "+path+": "+raw.slice(0,160));
    if(r.status!==429&&r.status<500)throw error;
    lastError=error;
   }else{
    try{return JSON.parse(raw)}catch{throw new Error("Magnit вернул не JSON: "+path)}
   }
  } catch(e) {
   const message=(e?.message||"")+" "+(e?.cause?.code||"");
   const retryable=/^Magnit API (429|5\\d\\d)/.test(message)||/fetch failed|network|timeout|timed out|ECONNRESET|EAI_AGAIN|ETIMEDOUT|UND_ERR/i.test(message);
   if(!retryable)throw e;
   const cause=e?.cause;
   lastError=new Error("Magnit network error at "+path+": "+[e?.message,cause?.code,cause?.message].filter(Boolean).join(" | "));
  }
  if(attempt<3)await new Promise(resolve=>setTimeout(resolve,500*Math.pow(2,attempt)));
 }
 throw lastError||new Error("Magnit network error at "+path);
}
function gatherStores(x,out=[]) {
 if(!x||typeof x!=="object")return out;
 if(Array.isArray(x)){for(const v of x)gatherStores(v,out);return out}
 if(x.externalId?.storeCode||x.storeCode)out.push(x);
 for(const v of Object.values(x))if(v&&typeof v==="object")gatherStores(v,out);
 return out;
}
export async function findStoreByAddress(address) {
 let last;
 for(const body of [{filters:{query:address},pagination:{number:1,size:30}},{query:address,pagination:{number:1,size:30}}]){
  try{
   const data=await api("/webgate/v1/stores-facade/search/detail","POST",body);
   const stores=gatherStores(data).map(s=>({storeCode:String(s.externalId?.storeCode||s.storeCode||""),address:s.address||s.fullAddress||s.name||"",storeType:"express"})).filter(s=>s.storeCode&&s.address);
   const norm=v=>v.toLowerCase().replace(/[.,]/g," ").replace(/\s+/g," ").trim();
   const q=norm(address);
   const match=stores.find(s=>norm(s.address)===q||norm(s.address).includes(q)||q.includes(norm(s.address)));
   if(match)return match;
   if(stores.length)throw new Error("Есть несколько похожих магазинов. Уточни адрес: "+stores.slice(0,5).map(s=>s.address+" (код "+s.storeCode+")").join("; "));
  }catch(e){last=e}
 }
 throw new Error(last?.message||"Магазин по этому адресу не найден. Укажи город, улицу и номер дома.");
}
function leaves(nodes,out=[]) { for(const n of nodes||[]){if(n.children?.length)leaves(n.children,out);else if(n.id!=null)out.push({id:Number(n.id),name:n.name||n.title||String(n.id)});} return out; }
function rubles(v){if(v==null||v==="")return null;const n=Number(v);return Number.isFinite(n)?Math.round(n)/100:null;}
function normalize(item,store){
 const promo=item.promotion||{},price=rubles(item.price),old=rubles(promo.oldPrice),id=item.productId||item.id;
 if(!id||!item.name||price==null)return null;
 const calc=old>price&&old>0?Math.round((old-price)/old*100):null;
 const apiDiscount=Number(promo.discountPercent);
 return {id:String(id),name:String(item.name),price,oldPrice:old,discount:calc??(Number.isFinite(apiDiscount)&&apiDiscount>0?apiDiscount:null),url:item.seoCode?ROOT+"/product/"+id+"-"+item.seoCode+"?shopCode="+store.storeCode+"&shopType="+IN_STORE_STORE_TYPE:ROOT+"/product/"+id+"?shopCode="+store.storeCode};
}
export async function scanStore(store){
 const tree=await api("/webgate/v3/categories/store/"+encodeURIComponent(store.storeCode)+"?storetype="+encodeURIComponent(IN_STORE_STORE_TYPE)+"&catalogtype="+IN_STORE_CATALOG_TYPE);
 const cats=leaves(tree.items||[]);
 if(!cats.length)throw new Error("Пустое дерево категорий каталога.");
 const products=new Map(),categoryStats=new Array(cats.length);
 let pagesScanned=0,reconciliationPages=0;
 // Run several independent categories concurrently. This cuts the dominant
 // per-category network wait while keeping a conservative limit for Magnit's API.
 let reconciliationBudget=64,nextCategory=0;
 async function scanCategory(cat,index){
  const detail={id:cat.id,name:cat.name,pages:0,itemsReceived:0,rawUniqueItems:0,uniqueItems:0,rejectedUniqueItems:0,itemsWithoutId:0,normalizedProducts:0,totalCount:null,hasMoreAtEnd:null,stoppedOnEmpty:false,reconciliationPages:0,reconciliationCapped:false,countMismatchUnresolved:false,normalizationMismatch:false,error:null};
  const rawIds=new Set(),categoryIds=new Set(),rejectedIds=new Set();
  let offset=0;
  const addItems=(items)=>{
   for(const item of items){
    const rawId=item?.productId||item?.id;
    if(!rawId){detail.itemsWithoutId++;continue;}
    const id=String(rawId);rawIds.add(id);
    const p=normalize(item,store);
    if(!p){rejectedIds.add(id);continue;}
    categoryIds.add(p.id);products.set(p.id,p);
   }
  };
  try{
   for(let page=0;page<200;page++){
    const data=await api("/webgate/v2/goods/search","POST",{categories:[cat.id],includeAdultGoods:true,pagination:{limit:32,offset},sort:{order:"desc",type:"popularity"},storeCode:String(store.storeCode),storeType:IN_STORE_STORE_TYPE,catalogType:IN_STORE_CATALOG_TYPE});
    pagesScanned++;detail.pages++;
    const items=data.items||[];detail.itemsReceived+=items.length;addItems(items);
    const pg=data.pagination||{};
    if(Number.isFinite(Number(pg.totalCount))&&pg.totalCount!==null&&pg.totalCount!=="")detail.totalCount=Number(pg.totalCount);
    detail.hasMoreAtEnd=pg.hasMore===true;
    if(pg.hasMore===false)break;
    if(!items.length){detail.stoppedOnEmpty=true;break;}
    offset=Number.isInteger(pg.nextOffset)?pg.nextOffset:offset+32;
    if(page===199)throw new Error("Достигнут лимит 200 страниц категории");
   }
   if(detail.totalCount!==null&&categoryIds.size<detail.totalCount){
    while(reconciliationBudget>0){
     const probeOffset=detail.reconciliationPages;
     if(probeOffset>=detail.totalCount)break;
     reconciliationBudget--;
     const recovery=await api("/webgate/v2/goods/search","POST",{categories:[cat.id],includeAdultGoods:true,pagination:{limit:1,offset:probeOffset},sort:{order:"desc",type:"popularity"},storeCode:String(store.storeCode),storeType:IN_STORE_STORE_TYPE,catalogType:IN_STORE_CATALOG_TYPE});
     pagesScanned++;reconciliationPages++;detail.reconciliationPages++;
     const recoveredItems=recovery.items||[];detail.itemsReceived+=recoveredItems.length;addItems(recoveredItems);
    }
    if(reconciliationBudget===0&&detail.reconciliationPages<detail.totalCount)detail.reconciliationCapped=true;
   }
  }catch(e){detail.error=e?.message||String(e);}
  detail.rawUniqueItems=rawIds.size;detail.uniqueItems=categoryIds.size;detail.rejectedUniqueItems=rejectedIds.size;
  detail.countMismatchUnresolved=detail.totalCount!==null&&rawIds.size<detail.totalCount;
  detail.normalizationMismatch=rawIds.size>categoryIds.size;
  detail.normalizedProducts=categoryIds.size;
  categoryStats[index]=detail;
 }
 async function runner(){
  while(true){
   const index=nextCategory++;
   if(index>=cats.length)return;
   await scanCategory(cats[index],index);
  }
 }
 await Promise.all(Array.from({length:Math.min(4,cats.length)},()=>runner()));
 const transient=categoryStats.find(c=>c?.error&&/network error|timeout|timed out|fetch failed|ECONNRESET|EAI_AGAIN|ETIMEDOUT|Magnit API (?:429|5\\d\\d)/i.test(c.error));
 if(transient)throw new Error("Временная ошибка сети в категории "+transient.name+": "+transient.error);
 return {products:[...products.values()],categoryCount:cats.length,pagesScanned,reconciliationPages,categoryStats};
}
export async function searchStoreProducts(store,term){
 const data=await api("/webgate/v2/goods/search","POST",{
  term,
  pagination:{limit:50,offset:0},
  sort:{order:"desc",type:"popularity"},
  storeCode:String(store.storeCode),
  storeType:IN_STORE_STORE_TYPE,
  catalogType:IN_STORE_CATALOG_TYPE,
  includeAdultGoods:true
 });
 const items=(data.items||[]).map(item=>normalize(item,store)).filter(Boolean);
 return {term,totalCount:data.pagination?.totalCount??null,returned:(data.items||[]).length,products:items};
}


// Read one product card for one exact physical store (not delivery or pickup).
export async function getProductStoreDetails(store,productId){
 const path="/webgate/v2/goods/"+encodeURIComponent(productId)+"/stores/"+encodeURIComponent(store.storeCode)+"?storetype="+encodeURIComponent(IN_STORE_STORE_TYPE)+"&catalogtype="+IN_STORE_CATALOG_TYPE;
 return api(path);
}
