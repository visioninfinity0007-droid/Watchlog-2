"use client";
import {withSite} from "../../site-context";
import {OwnerPage,Lead,Notice,Loading,SiteSelect} from "../../owner/ui";
import useDelivery from "./use-delivery";
import RecipientForm from "./recipient-form";
import RecipientList from "./recipient-list";
import DeliveryHistory,{statusLabel,channelLabel} from "./delivery-history";
import PeriodPreferences from "./period-preferences";

export default function CustomerDelivery(){
 const d=useDelivery(),active=d.recipients.filter(r=>r.enabled).length,latest=d.history[0];
 const q=new URLSearchParams(typeof window==="undefined"?"":window.location.search);
 const back=new URLSearchParams({view:q.get("view")||"yesterday"});
 if(back.get("view")==="yesterday"&&/^\d{4}-\d{2}-\d{2}$/.test(q.get("date")||""))back.set("date",q.get("date"));
 const selectedDay=back.get("date");
 const selectedRecords=selectedDay?d.history.filter(h=>h.date===selectedDay):[];
 let title="No recipients configured for this site",body="Add a recipient to request report delivery.",tone="unknown";
 if(d.recipients.length&&!active){title="Report delivery is paused";body="Resume a recipient to request future delivery.";tone="warn"}
 else if(active){title=active+" enabled recipient"+(active===1?"":"s");body=!d.historyLoaded?"Checking delivery records.":d.historyError?"Delivery history is unavailable.":!latest?"No delivery record was returned for the last 90 days.":"Latest site update · "+latest.date+" · "+statusLabel(latest.status)+". "+(latest.status==="provider_accepted"?"Receipt has not been confirmed.":"");if(latest?.status==="failed")tone="warn";}
 return <OwnerPage active="Reports" email={d.email} siteId={d.siteId} kicker={["Reports","Delivery"]} title="Report delivery"
 actions={<><SiteSelect sites={d.sites} value={d.siteId} onChange={d.choose}/><a className="ow-btn quiet" href={withSite("/reports/?"+back,d.siteId)}>Back to reports</a></>}>
 {d.notice&&<p role="status">{d.notice}</p>}
 {d.error&&<Notice tone="bad">{d.error} <button type="button" className="ow-btn quiet small" onClick={()=>location.reload()}>Retry delivery</button> <a href="/reports/delivery/">Choose delivery settings</a></Notice>}
 {!d.loaded?<Loading label="Loading report delivery"/>:!d.siteId?d.error?null:<a href="/setup/">Choose or set up a site</a>:!d.unconfirmed&&(!d.error||d.sites.length>0)&&<>
 <Lead tone={tone} title={title} body={body}/>
 <p className="ow-muted">Showing the selected site's recipients, including account-wide recipients. Changes to an all-sites recipient apply to every site. History includes up to 100 records from the last 90 days. A saved report or accepted send does not confirm receipt.</p>
 {selectedDay&&<section className="ow-sec" aria-label="Selected report delivery"><h2>Delivery for {selectedDay}</h2>
 {!d.historyLoaded?<Loading label="Checking this report date"/>:d.historyError?<p>Delivery for this date is unconfirmed.</p>:!selectedRecords.length?<p>No matching record appears in the returned history. Delivery is unconfirmed.</p>:<>
 {selectedRecords.map(h=><p key={h.id}>{channelLabel(h.channel)} · {statusLabel(h.status)}</p>)}
 <p className="ow-muted">Records match the site and date. They do not identify a particular revision or confirm receipt.</p></>}
 </section>}
 {d.historyError&&<button type="button" className="ow-btn quiet" disabled={d.saving} onClick={d.retryHistory}>Retry delivery history</button>}
 <RecipientList delivery={d}/>
 <RecipientForm key={d.siteId} delivery={d}/>
 <PeriodPreferences key={"period:"+d.siteId} delivery={d}/>
 <DeliveryHistory items={d.history} timezone={d.timezone} loaded={d.historyLoaded} error={d.historyError}/>
 </>}
 </OwnerPage>;
}
