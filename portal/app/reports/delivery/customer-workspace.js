"use client";
import {withSite} from "../../site-context";
import {OwnerPage,Lead,Notice,Loading,SiteSelect} from "../../owner/ui";
import useDelivery from "./use-delivery";
import RecipientForm from "./recipient-form";
import RecipientList from "./recipient-list";
import DeliveryHistory,{statusLabel} from "./delivery-history";
import PeriodPreferences from "./period-preferences";

export default function CustomerDelivery(){
 const d=useDelivery(),active=d.recipients.filter(r=>r.enabled).length,latest=d.history[0];
 let title="No recipients configured for this site",body="Add a recipient to request report delivery.",tone="unknown";
 if(d.recipients.length&&!active){title="Report delivery is paused";body="Resume a recipient to request future delivery.";tone="warn"}
 else if(active){title=active+" enabled recipient endpoint"+(active===1?"":"s");body=!d.historyLoaded?"Checking delivery records.":d.historyError?"Delivery history is unavailable.":!latest?"No send has been recorded for this site.":"Latest recorded outcome: "+statusLabel(latest.status)+". "+(latest.status==="provider_accepted"?"Receipt has not been confirmed.":"");if(latest?.status==="failed")tone="warn";}
 return <OwnerPage active="Reports" email={d.email} siteId={d.siteId} kicker={["Reports","Delivery"]} title="Report delivery"
 actions={<><SiteSelect sites={d.sites} value={d.siteId} onChange={d.choose}/><a className="ow-btn quiet" href={withSite("/reports/",d.siteId)}>Back to reports</a></>}>
 {d.error&&<Notice tone="bad">{d.error}</Notice>}
 {!d.loaded?<Loading label="Loading report delivery"/>:(!d.error||d.sites.length>0)&&<>
 <Lead tone={tone} title={title} body={body}/>
 <p className="ow-muted">Showing the selected site's recipients, including account-wide recipients. Changes to an all-sites recipient apply to every site. Delivery depends on the configured transport.</p>
 <RecipientList delivery={d}/>
 <RecipientForm key={d.siteId} delivery={d}/>
 <PeriodPreferences key={"period:"+d.siteId} delivery={d}/>
 <DeliveryHistory items={d.history} timezone={d.timezone} loaded={d.historyLoaded} error={d.historyError}/>
 </>}
 </OwnerPage>;
}
