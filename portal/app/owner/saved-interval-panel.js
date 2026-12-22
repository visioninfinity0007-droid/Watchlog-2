"use client";
import {useEffect,useState} from "react";
import {supabase} from "../../lib/supabase";
import {validIntervalViews} from "./saved-interval-views.mjs";
export default function SavedIntervalPanel({siteId,date}){
 const [result,setResult]=useState(null),[error,setError]=useState(false);
 useEffect(()=>{let live=true;setResult(null);setError(false);
  supabase().rpc("wl_my_saved_interval_views",{p_site:siteId,p_date:date}).then(r=>{if(!live)return;if(r.error||!validIntervalViews(r.data,siteId,date)){setError(true);return;}setResult(r.data);}).catch(()=>{if(live)setError(true);});
  return()=>{live=false};
 },[siteId,date]);
 const d=validIntervalViews(result,siteId,date)?result:null;
 return <div style={{marginTop:12}}><h3>Activity by area</h3>
 <p className="ow-muted">People may appear more than once. Use the register for attendance.</p>
 {error?<p>Activity could not be confirmed. Refresh to try again.</p>:!d?<p>Checking activity…</p>:d.status==="governed_source_required"?<p>Open the approved daily report for this date.</p>:d.status==="calendar_unconfirmed"?<p>Operating calendar not confirmed.</p>:<>
 <p>{d.saved_intervals} of {d.expected_intervals} periods have a record. {d.complete_intervals} were fully reviewed.</p>
 {d.views.length?<div className="ow-rows">{d.views.map(v=><div key={v.camera_id}><b>{v.label}</b><p>Peak seen at once: {v.peak}; average in observed views: {v.sample_average}.</p><small>Observed in {v.represented_intervals} periods of 15 minutes.</small></div>)}</div>:<p>No confirmed counts for this period.</p>}
 </>}
 </div>;
}
