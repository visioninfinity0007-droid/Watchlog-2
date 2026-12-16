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
 return <div style={{marginTop:12}}><h3>Saved quarter-hour observations</h3>
 <p className="ow-muted">Separate from hourly reviews and frozen daily reports. Values describe observed camera views, not unique people or continuous occupancy.</p>
 {error?<p>Saved interval observations could not be verified.</p>:!d?<p>Checking saved interval observations…</p>:d.status==="governed_source_required"?<p>Requires an approved governed reporting source.</p>:d.status==="calendar_unconfirmed"?<p>Operating calendar not confirmed.</p>:<>
 <p>{d.saved_intervals} of {d.expected_intervals} completed operating quarter-hours have saved results; {d.complete_intervals} have complete offered samples.</p>
 {d.views.length?<div className="ow-rows">{d.views.map(v=><div key={v.camera_id}><b>{v.label}</b><p>Peak seen at once: {v.peak}; average in observed views: {v.sample_average}.</p><small>{v.sample_count} qualified observations across {v.represented_intervals} quarter-hours.</small></div>)}</div>:<p>No qualified camera observations were saved for this window. Counts remain unknown.</p>}
 </>}
 </div>;
}
