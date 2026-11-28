"use client";
import {Section,Status,Empty,Loading,Notice} from "../../owner/ui";
export function channelLabel(v){return v==="whatsapp"?"WhatsApp":v==="both"?"Email + WhatsApp":v==="email"?"Email":"Other"}
export function statusLabel(v){return ({provider_accepted:"Accepted by provider",send_recorded:"Send recorded · receipt unconfirmed",failed:"Failed",pending:"Waiting to send",sending:"Sending",paused:"Paused",superseded:"Earlier send already recorded",skipped:"Not sent"})[v]||"Not confirmed"}
function statusTone(v){return v==="provider_accepted"?"ok":v==="failed"?"bad":"unknown"}
function when(v,tz){if(!v)return "—";try{return new Intl.DateTimeFormat("en-PK",{timeZone:tz||"UTC",dateStyle:"medium",timeStyle:"short"}).format(new Date(v))}catch{return "—"}}
function Rows({items,timezone}){
 return <div className="ow-scroll-x" role="region" aria-label="Report delivery history" tabIndex={0}><table className="ow-table">
  <thead><tr><th>Report date</th><th>Channel</th><th>Recorded outcome</th><th>Last update ({timezone||"site time"})</th></tr></thead>
  <tbody>{items.map(h=><tr key={h.id}><td>{h.date}</td><td>{channelLabel(h.channel)}</td><td><Status tone={statusTone(h.status)}>{statusLabel(h.status)}</Status>{h.attempts>1&&<small className="ow-muted"> · {h.attempts} attempts</small>}</td><td>{when(h.recorded_at,timezone)}</td></tr>)}</tbody>
 </table></div>;
}
export default function DeliveryHistory({items,timezone,loaded,error}){
 return <Section title="Delivery history for this site" note="The provider may accept a message without confirming that it arrived or was read. These records do not prove receipt.">
 {!loaded?<Loading label="Checking delivery records"/>:error?<Notice tone="bad">{error}</Notice>:items.length?<><Rows items={items.slice(0,10)} timezone={timezone}/>{items.length>10&&<details className="ow-details" style={{marginTop:12}}><summary>Earlier records · {items.length-10}</summary><Rows items={items.slice(10)} timezone={timezone}/></details>}</>:<Empty title="No delivery records yet">A configured recipient does not mean a report has been sent.</Empty>}
 </Section>;
}
