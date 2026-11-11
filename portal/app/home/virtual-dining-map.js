"use client";

import {useEffect,useMemo,useState} from "react";
import {supabase} from "../../lib/supabase";

const LABELS = {turf:"Turf seating",paved:"Paved seating",route:"Access / service route"};

function siteTime(stamp,timeZone) {
  if(!stamp)return "Time unavailable";
  try {return new Intl.DateTimeFormat("en-PK",{timeZone:timeZone||"Asia/Karachi",day:"numeric",month:"short",hour:"numeric",minute:"2-digit"}).format(new Date(stamp));}
  catch {return "Time unavailable";}
}

export default function VirtualDiningMap({siteId}){
  const [setup,setSetup]=useState(null);
  const [camera,setCamera]=useState("");
  const [area,setArea]=useState("turf");
  const [showAnchors,setShowAnchors]=useState(false);
  const [frames,setFrames]=useState({});
  const [state,setState]=useState("loading");
  const [configError,setConfigError]=useState(false);

  useEffect(()=>{
    if(!siteId)return;
    let live=true;
    setSetup(null);setCamera("");setFrames({});setConfigError(false);
    supabase().rpc("wl_restaurant_site_config",{p_site_id:siteId}).then(({data,error})=>{
      if(!live)return;
      if(error||!data?.enabled||!data?.intelligence_context?.virtual_table_areas){setConfigError(true);return;}
      const geometry=data.intelligence_context.virtual_table_areas;
      const approvedCameras=(data.cameras||[]).filter(c=>c.enabled===true);
      const views=Object.entries(geometry.views||{}).filter(([key,v])=>approvedCameras.some(c=>c.camera_id===v.camera_id&&c.camera===v.camera));
      if(!views.length){setConfigError(true);return;}
      setSetup({timeZone:data.timezone,views:Object.fromEntries(views),anchors:data.tables||[]});
      setCamera(views[0][0]);
    }).catch(()=>{if(live)setConfigError(true);});
    return()=>{live=false;};
  },[siteId]);

  const source=setup?.views?.[camera];
  const cameras=useMemo(()=>Object.entries(setup?.views||{}),[setup]);
  const referenceAnchors=useMemo(()=>{
    if(!source)return [];
    return (setup?.anchors||[]).filter(x=>x.camera_id===source.camera_id&&x.active!==false).filter(x=>x.anchor&&Number.isFinite(Number(x.anchor.x))&&Number.isFinite(Number(x.anchor.y))).map(x=>({key:x.table_key,x:Number(x.anchor.x),y:Number(x.anchor.y)}));
  },[setup,source]);

  useEffect(()=>{
    if(!source)return;
    if(frames[camera]){setState("ready");return;}
    let live=true;setState("loading");
    supabase().rpc("wl_camera_config_snapshot",{p_camera_id:source.camera_id}).then(({data,error})=>{
      if(!live)return;
      if(error||!data?.image_b64||data?.camera_id!==source.camera_id||!/^image\/(jpeg|png|webp)$/i.test(data.content_type||"")){setState("unavailable");return;}
      setFrames(old=>({...old,[camera]:{mime:data.content_type,image:data.image_b64,at:data.captured_at}}));setState("ready");
    }).catch(()=>{if(live)setState("unavailable");});
    return()=>{live=false;};
  },[camera,source?.camera_id]);

  if(configError)return <p className="cwi-table-truth">Virtual seating layout is not available for this site.</p>;
  if(!setup)return <p className="cwi-table-truth" role="status">Loading the seating layout…</p>;
  const frame=frames[camera];
  const areaSet=source?.polygons||[];
  const selected=areaSet.find(z=>z.key===area);
  return <div className="cwi-virtual-map">
    <div className="cwi-map-top">
      <div><span className="cwi-map-eyebrow">OUTDOOR DINING AREA</span><h4>Seating area map</h4><p>Two views of shared seating. Choose a view or area.</p></div>
      <div className="cwi-map-switch" role="group" aria-label="Dining view">
        {cameras.map(([key,v])=><button type="button" key={key} aria-pressed={camera===key} className={camera===key?"active":""} onClick={()=>{setCamera(key);setArea("turf")}}>{v.camera}</button>)}
      </div>
    </div>
    <div className="cwi-map-body">
      <div className="cwi-map-display">
        <div className="cwi-map-image-frame">
          {frame?<img width={640} height={360} className="cwi-map-photo" src={`data:${frame.mime};base64,${frame.image}`} alt={`${source.camera} view of the outdoor seating area`}/>
            :<div className="cwi-map-not-ready" role="status">{state==="loading"?"Loading seating view…":"Seating image unavailable; area layout may be incomplete."}</div>}
          <svg className="cwi-map-svg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-label="Virtual seating area boundaries">
            {areaSet.map(z=><polygon key={z.key} points={z.poly.map(([x,y])=>`${Math.round(x*1000)},${Math.round(y*1000)}`).join(" ")}
              className={`cwi-map-polygon ${z.key===area?"selected":""} ${z.key}`}/>) }
            {showAnchors&&referenceAnchors.map(a=><g key={a.key} className="cwi-map-anchor" aria-label={`${a.key} provisional table reference`}>
              <circle cx={a.x*1000} cy={a.y*1000} r="21"/><text x={a.x*1000} y={a.y*1000+6} textAnchor="middle">{a.key.slice(-2)}</text>
            </g>)}
          </svg>
          <div className="cwi-map-photo-caption">{frame?`Latest available view · ${siteTime(frame.at,setup.timeZone)}`:`${source.camera} · area layout only`}</div>
        </div>
        <label className="cwi-map-anchor-switch"><input type="checkbox" checked={showAnchors} onChange={e=>setShowAnchors(e.target.checked)}/> Show provisional table reference points ({referenceAnchors.length})</label>
        <div className="cwi-map-legend" role="group" aria-label="Choose mapped area">
          {areaSet.map(z=><button key={z.key} className={area===z.key?"active":""} aria-pressed={area===z.key} type="button" onClick={()=>setArea(z.key)}>
            <i className={`cwi-map-swatch ${z.key}`} aria-hidden="true"/><span>{LABELS[z.key]||z.label}</span><b>{z.key==='route'?"Excluded":"Dining"}</b>
          </button>)}
        </div>
      </div>
      <aside className="cwi-map-meta">
        <span className="cwi-map-eyebrow">SELECTED AREA</span>
        <h4>{selected?LABELS[selected.key]||selected.label:"Outdoor seating"}</h4>
        <p>{area==="turf"?"Tables positioned on the outdoor turf seating area.":area==="paved"?"Tables in the paved outdoor seating area.":"Service and access path, not counted as dining."}</p>
        <div className="cwi-map-meta-item"><span>Views</span><strong>Shared seating area</strong></div>
        <div className="cwi-map-meta-item"><span>Table reference points</span><strong>{referenceAnchors.length} in this view</strong></div>
        <div className="cwi-map-meta-item"><span>Cross-view table matches</span><strong>Not confirmed</strong></div>
        <p className="cwi-map-footnote">This is a camera-based area map, not a surveyed floor plan. Reference points do not represent verified unique tables. Tables can move or join, so the two camera counts cannot be added together.</p>
      </aside>
    </div>
  </div>;
}