export const roles={common_area:"Common area",waste_collection:"Waste collection area",access_road:"Access road"};
export const checks={permission:"Written permission for each selected common-area view",network:"Recorder, network and reconnect tests documented",reporting:"Reporting scope, schedule and coverage limitations agreed",alerts:"Human-reviewed alerts, routing and escalation agreed",privacy:"Access, privacy and retention controls agreed",field_acceptance:"Eight-camera field acceptance completed"};
export const reference=v=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const object=v=>v&&typeof v==="object"&&!Array.isArray(v);
export function validMapping(mapping,inventory){
 return object(mapping)&&Object.keys(mapping).length===8&&Object.entries(mapping).every(([id,role])=>reference(id)&&Object.hasOwn(roles,role)&&inventory.some(c=>c.id===id&&c.configured===true&&c.purpose===role));
}
export function validChecks(value){return object(value)&&Object.keys(value).length===6&&Object.keys(checks).every(k=>typeof value[k]==="boolean");}
export function validPilot(d,site){
 if(!d||d.schema!=="association-pilot-v1"||d.site_id!==site||typeof d.applicable!=="boolean")return false;
 if(!d.applicable)return true;
 if(typeof d.can_edit!=="boolean"||!Array.isArray(d.inventory)||!Number.isSafeInteger(d.revision)||d.revision<0||d.activation!=="not_performed"||!object(d.mapping)||!object(d.checks))return false;
 if(new Set(d.inventory.map(c=>c?.id)).size!==d.inventory.length||!d.inventory.every(c=>c&&reference(c.id)&&typeof c.configured==="boolean"))return false;
 if(d.revision===0)return d.status==="not_prepared"&&Object.keys(d.mapping).length===0&&Object.keys(d.checks).length===0;
 if(!reference(d.evidence_ref)||!validChecks(d.checks)||Object.keys(d.mapping).length!==8||!Object.entries(d.mapping).every(([id,role])=>reference(id)&&Object.hasOwn(roles,role)))return false;
 return d.status===(!validMapping(d.mapping,d.inventory)?"mapping_changed":Object.values(d.checks).every(Boolean)?"attested_ready":"preparation_incomplete");
}
