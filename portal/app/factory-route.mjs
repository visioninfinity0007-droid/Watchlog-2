const paths={
 production:["Production","production_zone","assembly"],
 warehouse:["Warehouse & packing","warehouse","storage","raw_materials","finished_goods","packing","receiving"],
 dispatch:["Loading & dispatch","loading","loading_dock","dispatch"],
 vehicles:["Vehicles & parking","parking","vehicle_gate"]
};
export const sections=Object.freeze(paths);
export function factorySite(studio,id){
 const sites=Array.isArray(studio?.sites)&&studio.sites.filter(s=>s?.id===id);
 return id&&sites?.length===1&&sites[0].site_type==="manufacturing"?sites[0]:null;
}
export function factoryLink(destination,id,from,search){
 const target=new URL(destination,"https://site.invalid");
 if(target.origin!=="https://site.invalid"||!id)return destination;
 const q=target.searchParams,src=new URLSearchParams(search);
 if(q.has("site")&&q.get("site")!==id)return destination;
 q.set("site",id);
 const current=src.getAll("site");
 if(current.length===0||current.length===1&&current[0]===id){
  const add=(key,ok)=>{
   const v=src.getAll(key);
   if(v.length===1&&ok(v[0])&&!q.has(key))q.set(key,v[0]);
  };
  const reportPeriod=target.pathname==="/reports/"&&q.has("view")&&q.get("view")!=="yesterday";
  const dateKey=src.has("date")?"date":"returnDate";
  const dates=src.getAll(dateKey),d=dates[0];
  const validDate=d=>/^\d{4}-\d\d-\d\d$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().startsWith(d);
  if(dates.length===1&&validDate(d)&&!q.has("date")&&!q.has("returnDate"))
   q.set(reportPeriod?"returnDate":"date",d);
  add("shift",s=>s.length>0&&s.length<=60&&!/[<>\u0000-\u001f]/.test(s));
  if(from===target.pathname&&!q.has("queue")){
   for(const k of ["filter","days","category","severity","status","period","area","use"])add(k,v=>/^[a-z0-9_-]{1,40}$/i.test(v));
  }
 }
 if(target.pathname==="/reports/"&&q.has("date")&&!q.has("view"))q.set("view","yesterday");
 return target.pathname+"?"+q+target.hash;
}
