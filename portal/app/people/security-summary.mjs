const count=n=>Number.isSafeInteger(n)&&n>=0;
const uuid=x=>typeof x==="string"&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
export function securitySummary(board,site){
 const unavailable={total:null,rows:[],remaining:null};
 if(!site||board?.site?.site_id!==site||!count(board.site.open)||!Array.isArray(board.rows))return unavailable;
 const total=board.site.open;
 let mapped=0,visible=0,complete=true;
 const seen=new Set(),rows=[];
 for(const c of board.rows){
   if(!c?.id||seen.has(c.id)||c.site_id!=null&&c.site_id!==site)return unavailable;
   seen.add(c.id);
   if(!count(c.open)){complete=false;continue}
   mapped+=c.open;
   if(mapped>total)return unavailable;
   if(!c.open||c.restricted!==false||!uuid(c.id))continue;
   visible+=c.open;
   rows.push({id:c.id,name:c.name,device:c.device,channel:c.channel,open:c.open});
 }
 rows.sort((a,b)=>b.open-a.open||a.name.localeCompare(b.name));
 return {total,rows,remaining:complete?total-visible:null};
}
export function incidentLink(site,{camera,date}={}){
 if(!site||camera&&date||camera!=null&&!uuid(camera))return null;
 const args=new URLSearchParams({site});
 if(date!=null){
   if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)return null;
   args.set("reportDay",date);
 }else{
   args.set("queue","unresolved");
   if(camera)args.set("camera",camera);
 }
 return "/incidents/?"+args;
}
