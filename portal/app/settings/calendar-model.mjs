const record=x=>x&&typeof x==="object"&&!Array.isArray(x);
const date=x=>typeof x==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString().slice(0,10)===x;
export const weekdays=["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"];
export function validWindows(items){
 if(!Array.isArray(items)||items.length>12)return false;
 let prior=0;
 for(const w of items){
  if(!record(w)||!Number.isInteger(w.start)||!Number.isInteger(w.end)||w.start<prior||w.start>=1440||
     w.end<=w.start||w.end>w.start+1440||Object.keys(w).some(k=>!["start","end","label"].includes(k))||
     (Object.hasOwn(w,"label")&&(typeof w.label!=="string"||Array.from(w.label).length>60)))return false;
  prior=w.end;
 }
 return true;
}
export function validCalendar(d,site){
 return !!site&&d?.schema==="business-calendar-v1"&&d.site_id===site&&typeof d.can_edit==="boolean"&&
   typeof d.timezone==="string"&&!!d.timezone.trim()&&date(d.local_date)&&Number.isSafeInteger(d.revision)&&d.revision>=0&&
   (d.revision?date(d.effective_from):d.effective_from==null)&&record(d.weekly)&&record(d.exceptions)&&
   Object.entries(d.weekly).every(([k,v])=>/^[1-7]$/.test(k)&&validWindows(v))&&
   Object.entries(d.exceptions).every(([k,v])=>date(k)&&validWindows(v));
}
export function weekPreview(weekly){
 const days=weekdays.map((name,i)=>({name,items:[...(weekly[i+1]||[])].sort((a,b)=>a.start-b.start)}));
 return days.map(({name,items},i)=>{
   const next=days[(i+1)%7];
   const error=!validWindows(items)?"Check the times":
     items.at(-1)?.end>1440+next.items[0]?.start?"Overlaps "+next.name:null;
   return {name,items,error};
 });
}
