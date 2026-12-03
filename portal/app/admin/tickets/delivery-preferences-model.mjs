const time=/^(?:[01]\d|2[0-3]):[0-5]\d(?::00(?:\.0+)?)?$/;
const severity=new Set(["info","attention","critical"]);
export function deliveryPreferences(p){
 if(!p||typeof p.enabled!=="boolean"||typeof p.urgent_override!=="boolean"||!severity.has(p.minimum_severity)||typeof p.timezone!=="string"||!p.timezone.trim())return null;
 const start=p.quiet_start??"",end=p.quiet_end??"";
 if(typeof start!=="string"||typeof end!=="string"||Boolean(start)!==Boolean(end)||start&&(!time.test(start)||!time.test(end)||start.slice(0,5)===end.slice(0,5)))return null;
 return {enabled:p.enabled,minimum_severity:p.minimum_severity,quiet_start:start.slice(0,5),quiet_end:end.slice(0,5),timezone:p.timezone,urgent_override:p.urgent_override};
}
export function deliveryArgs(form){
 const p=deliveryPreferences({...form,timezone:typeof form?.timezone==="string"?form.timezone.trim():""});
 if(!p)throw Error("Enter valid delivery settings and both different quiet-hour times, or leave both blank.");
 return {p_enabled:p.enabled,p_minimum:p.minimum_severity,p_quiet_start:p.quiet_start||null,p_quiet_end:p.quiet_end||null,p_timezone:p.timezone,p_urgent_override:p.urgent_override};
}
export function preferenceReceipt(args,row){
 const p=deliveryPreferences(row);if(!p)return false;
 return p.enabled===args.p_enabled&&p.minimum_severity===args.p_minimum&&(p.quiet_start||null)===args.p_quiet_start&&(p.quiet_end||null)===args.p_quiet_end&&p.timezone===args.p_timezone&&p.urgent_override===args.p_urgent_override;
}
export function deliveryReceipt(name,args,row){
 if(name==="wl_my_ticket_delivery_revoke")return row===true;
 return name==="wl_my_ticket_delivery_preferences"&&preferenceReceipt(args,row);
}
export function deliveryReadback(name,args,data){
 if(name==="wl_my_ticket_delivery_preferences")return preferenceReceipt(args,data?.preferences);
 if(name==="wl_my_ticket_delivery_revoke")return Array.isArray(data?.devices)&&data.devices.filter(d=>d.id===args.p_device).length===1&&data.devices.some(d=>d.id===args.p_device&&d.enabled===false);
 return false;
}
