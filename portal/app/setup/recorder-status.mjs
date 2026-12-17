// The server deliberately omits the site-wide recorder for multi-recorder locations.
export function recorderStatus(ctx){
  const rows=Array.isArray(ctx?.recorders)?ctx.recorders:[];
  if(rows.length>1){
    const verified=rows.filter(r=>r?.state==="healthy").length;
    const ready=verified===rows.length;
    return {identified:rows.some(r=>r?.id&&r.state==="healthy"&&Array.isArray(r.camera_ids)&&r.camera_ids.length),ready,
      label:verified+" of "+rows.length+" recorders healthy",multiple:true};
  }
  const identified=ctx?.recorder?.identified===true;
  const ready=identified&&ctx?.connectivity?.agent_online===true&&(!rows.length||rows[0]?.state==="healthy");
  return {identified,ready,label:ready?"Identified":identified?"Check connection":"Waiting",multiple:false};
}
