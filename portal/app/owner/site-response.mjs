// Reject conflicting site tags in both top-level and nested records.
export const sameSite=(row,id)=>!!id&&!!row&&typeof row==="object"&&!Array.isArray(row)&&
 (!Object.hasOwn(row,"site_id")||row.site_id===id)&&(!row.site?.id||row.site.id===id);
export const scopedRows=(rows,id)=>Array.isArray(rows)&&rows.every(row=>sameSite(row,id));
export const siteChoices=rows=>Array.isArray(rows)&&rows.every(row=>typeof row?.id==="string"&&row.id.trim())&&new Set(rows.map(row=>row.id)).size===rows.length;
export function alertList(rows,siteId){
 return scopedRows(rows,siteId)&&rows.length<=100&&rows.every(row=>row.site_id===siteId&&typeof row.kind==="string"&&row.kind&&typeof row.id==="string"&&row.id.trim()&&typeof row.read==="boolean")&&
   new Set(rows.map(row=>JSON.stringify([row.kind,row.id]))).size===rows.length;
}
export function alertDestination(item,siteId,origin,filter){
    if(!siteId||typeof item?.href!=="string"||!item.href.startsWith("/")||item.site_id!==siteId)return null;
    try{
      const dest=new URL(item.href,origin);
      const paths={incident:"/incidents",review:"/incidents",report:"/reports",people:"/people",answer:"/ai",health:"/site-health"};
      const allowed={incident:["incident"],review:["moment"],report:["date","view"],people:["date","tab"],answer:["conversation"],health:[]}[item.kind];
      if(!Array.isArray(allowed)||dest.hash||dest.username||dest.password||[...dest.searchParams.keys()].some(k=>k!=="site"&&!allowed.includes(k)))return null;
      const single=key=>dest.searchParams.getAll(key).length===1&&dest.searchParams.get(key);
      if(dest.origin!==origin||single("site")!==String(siteId)||!item.id||dest.pathname.replace(/\/$/,"")!==paths[item.kind])return null;
      const field=item.kind==="incident"?"incident":item.kind==="review"?"moment":null;
      if(field&&(single(field)!==String(item.id)||dest.searchParams.has(field==="incident"?"moment":"incident")))return null;
      if(item.kind==="answer"&&!single("conversation"))return null;
      if(item.kind==="report"||item.kind==="people"){
        const date=single("date");
        if(!date||!/^\d{4}-\d{2}-\d{2}$/.test(date)||new Date(date+"T00:00:00Z").toISOString().slice(0,10)!==date)return null;
        if(item.kind==="report"?single("view")!=="yesterday":single("tab")!=="today"||!String(item.id).startsWith(siteId+"|")||!String(item.id).endsWith("|"+date))return null;
      }
      dest.searchParams.set("site",siteId);
      if(filter&&dest.pathname.replace(/\/$/,"")==="/incidents")dest.searchParams.set("attention",filter);
      return dest;
    }catch{return null}
  }
