"use client";
import {useState} from "react";
import {withSite} from "./site-context";

const guidance={
  archive:["Before archiving","Keep the original site. Confirm who can read older reports, how long evidence must remain available and what happens to schedules and charges."],
  restore:["Before restoring service","Confirm the original site ID, subscription, access list and calendar. Check each recorder and camera before resuming. A new site will not recover this history."],
  removed:["If the site is missing","Check the customer account and your access first. A missing site does not prove deletion. Keep the original site ID and the last known report date for support. Do not repeat a removal or create a replacement."]
};
export default function SiteRecovery({site,customer,openTab}){
 const [mode,pick]=useState("archive");
 const [heading,body]=guidance[mode];
 const count=Number.isSafeInteger(site.cameras)&&site.cameras>=0?site.cameras:null;
 return <details style={{paddingBlock:12,overflowWrap:"anywhere"}}>
   <summary>Review archive or recovery options</summary>
   <p>{customer&&customer+" · "}{site.name} · Site ID {site.id} · {site.timezone||"Time zone unknown"}</p>
   <p>{count===null?"Camera count unknown":count+" camera records"} · {site.last_seen_at||site.last_event?"Prior activity recorded":"Prior activity unconfirmed"}. Neither establishes archive status.</p>
   <label>Review a site change <select value={mode} onChange={e=>pick(e.target.value)}>
     <option value="archive">Keep history during closure</option>
     <option value="restore">Restore access or service</option>
     <option value="removed">Locate a missing site</option>
   </select></label>
   <div aria-live="polite"><h3>{heading}</h3><p>{body}</p></div>
   <p>Review only. No change or support request is sent. Archiving and restoration require separate approval. Permanent removal has no undo in Settings.</p>
   <div style={{display:"flex",gap:12,flexWrap:"wrap"}}>
     {openTab?<><button type="button" onClick={()=>openTab("reports")}>Review saved reports</button>
       <button type="button" onClick={()=>openTab("support")}>Check account access</button></>:<>
       <a href={withSite("/reports/?view=yesterday",site.id)}>Review this site’s reports</a>
       <a href={withSite("/site-health/",site.id)}>Verify installation status</a></>}
   </div>
 </details>;
}
