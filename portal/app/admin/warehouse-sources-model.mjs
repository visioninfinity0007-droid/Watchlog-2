const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const provider=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const states=new Set(["not_run","ok","retry","blocked","invalid_contract"]);
export function sourceInventory(data,tenant,site){
 if(!data||data.tenant_id!==tenant||data.site_id!==site||!Array.isArray(data.sources)||data.sources.length>100)return null;
 const ids=new Set(),refs=new Set(),rows=[];
 for(const x of data.sources){if(!x||!uuid.test(x.id)||typeof x.provider_ref!=="string"||!provider.test(x.provider_ref)||ids.has(x.id)||refs.has(x.provider_ref)||typeof x.enabled!=="boolean"||!states.has(x.state)||!(x.last_success===null||typeof x.last_success==="string"&&Number.isFinite(Date.parse(x.last_success))))return null;ids.add(x.id);refs.add(x.provider_ref);rows.push({id:x.id,provider_ref:x.provider_ref,enabled:x.enabled,state:x.state,last_success:x.last_success});}
 return {canStage:["warehouse","dark_store"].includes(data.site_type),rows};
}
export function sourceWriteArgs(tenant,site,action,value,reason){
 if(!uuid.test(tenant)||!uuid.test(site)||typeof reason!=="string"||reason.trim().length<4||reason.trim().length>2000)throw Error("Select the correct site and enter an audit reason of 4?2000 characters.");
 const args={p_tenant_id:tenant,p_site_id:site,p_reason:reason.trim()};
 if(action==="stage"&&typeof value==="string"&&provider.test(value))return {...args,p_provider:value};
 if(action==="pause"&&uuid.test(value))return {...args,p_integration:value};
 throw Error("Enter a valid opaque source identifier; never enter an endpoint or credentials.");
}
export function sourceReceipt(action,args,result){return Boolean(result&&uuid.test(result.id)&&result.tenant_id===args.p_tenant_id&&result.site_id===args.p_site_id&&result.enabled===false&&(action==="stage"||action==="pause"&&result.id===args.p_integration));}
export function sourceReadback(action,args,result,inventory){return Boolean(sourceReceipt(action,args,result)&&inventory?.rows.some(x=>x.id===result.id&&x.enabled===false&&(action==="pause"||x.provider_ref===args.p_provider)));}
