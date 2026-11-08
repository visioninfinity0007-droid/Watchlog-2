"use client";
// People module (migration 0211): identifying people, attendance, headcount, productivity.
// Owners and admins only. Faces are matched by WatchLog's own people worker against this tenant's
// enrolled people; nobody is named without recorded consent, and everyone else is "Visitor".
import {useCallback,useEffect,useMemo,useState} from "react";
import {supabase,say} from "../../lib/supabase";
import {requireTenant} from "../shell";
import {rememberSite,selectedSiteId} from "../site-context";
import {OwnerPage,SiteSelect,Lead,Section,Row,Status,Empty,Loading,Notice,Summary,Bars} from "../owner/ui";
import {fileToJpegB64} from "../../lib/face-photo";

const TABS=[["people","People"],["today","Attendance & headcount"],["productivity","Productivity"],["checks","Check names"]];
const LEVELS=[["looser","Looser"],["standard","Standard"],["stricter","Stricter"],["strictest","Strictest"]];

export function localDate(timeZone,offsetDays=0){
  const d=new Date(Date.now()+offsetDays*86400000);
  try{return new Intl.DateTimeFormat("en-CA",{timeZone:timeZone||"Asia/Karachi",year:"numeric",month:"2-digit",day:"2-digit"}).format(d)}
  catch{return d.toISOString().slice(0,10)}
}
export function minutesLabel(m){
  const n=Math.max(0,Math.round(Number(m)||0));if(!n)return"—";
  const h=Math.floor(n/60),r=n%60;return h?(r?h+" h "+r+" min":h+" h"):r+" min";
}
export function attendanceNote(p){
  if(!p.present)return"Not seen";
  return [p.late?"Late":null,p.left_early?"Left early":null].filter(Boolean).join(" · ")||"On time";
}
export function nextLevel(current,direction){
  const order=["looser","standard","stricter","strictest"],i=Math.max(0,order.indexOf(current||"standard"));
  return order[Math.max(0,Math.min(order.length-1,i+(direction==="stricter"?1:-1)))];
}
// Text for the sign at each entrance (the plan: signage text supplied to the tenant).
export const SIGN_TEXT="This site uses CCTV with staff recognition. Our cameras recognise members of staff who have agreed to it, to record attendance. Visitors are not identified. Please ask at reception if you have any questions.";
export function staffedLine(pr){
  if(!pr||pr.working_hours==null||pr.staffed_hours==null)return null;
  const w=Number(pr.working_hours),st=Number(pr.staffed_hours);if(!w)return null;
  return{value:st.toFixed(1)+" of "+w.toFixed(0)+" h",label:"Staffed during working hours",note:Math.round(st/w*100)+"% of working hours had staff on site"};
}
export function monthLine(p,att){
  if(p?.days_present_month==null||att?.month_working_days==null)return"—";
  return p.days_present_month+" of "+att.month_working_days+(Number(att.month_working_days)===1?" day":" days");
}
// Self-enrolment (0215): the link staff open, and the WhatsApp message that carries it.
export function joinUrl(token,origin){return (origin||"")+"/join/?t="+token}
export function whatsappHref(url,company){
  return "https://wa.me/?text="+encodeURIComponent("Please add your details and photos to "+(company||"our")+" staff list: "+url);
}
export function waitingLine(p){
  const n=Number(p.photos||0),ok=Number(p.photos_enrolled||0),checking=Number(p.photos_checking||0);
  const photos=checking?(n+(n===1?" photo":" photos")+", being checked"):ok?(ok+" of "+n+(n===1?" photo shows":" photos show")+" a clear face"):"No photo shows a clear face — ask for others";
  return [p.role==="staff"?"Staff":"Regular visitor",p.employee_ref?("ID "+p.employee_ref):null,p.phone||null,photos].filter(Boolean).join(" · ");
}
export function photoProblem(p){
  const n=Number(p.photos_problem||0);if(!n)return null;
  return n===1?"1 photo had no clear single face — add another":n+" photos had no clear single face — add others";
}

// Accuracy (0213): what the owner's checks say, in owner words.
export function accuracyLead(a){
  if(!a)return null;
  const n=Number(a.names_checked||0),w=Number(a.names_wrong||0);
  if(a.gate==="failed")return{tone:"bad",title:"Some names were wrong",
    body:w+" of "+n+" names you checked "+(w===1?"was":"were")+" wrong. Make recognition stricter so WatchLog names someone only when it is surer."};
  if(a.gate==="passed")return{tone:"ok",title:"Recognition is reliable at this site",
    body:n+" names checked in the last "+a.days+" days, "+(w?w+" wrong.":"none wrong.")};
  const need=Number(a.names_needed??200);
  return{tone:"unknown",title:"Check a few names each day",
    body:(n?n+(n===1?" name":" names")+" checked so far. ":"")+"After "+(need>=200?"200":need+" more")+" checked names WatchLog can tell you how reliable recognition is here."};
}
export function suggestionText(a){
  if(!a)return null;
  if(a.suggest==="stricter")return"Suggested: make recognition stricter.";
  if(a.suggest==="more_photos")return a.staff_missed+" of "+a.visitors_checked+" visitors you checked were your staff. Add more photos of them, from different angles and in different light.";
  if(a.suggest==="looser")return"Almost every unsure sighting was right. Recognition can be a little looser, so fewer need your check.";
  return null;
}
// The face outline on a camera view: face box [x,y,w,h] in pixels of the view, as percentages.
export function faceBoxStyle(box,size){
  if(!Array.isArray(box)||box.length!==4||!size||!size[0]||!size[1])return null;
  const pct=(v,d)=>Math.max(0,Math.min(100,v/d*100)).toFixed(2)+"%";
  return{left:pct(box[0],size[0]),top:pct(box[1],size[1]),width:pct(box[2],size[0]),height:pct(box[3],size[1])};
}
function FaceView({view}){
  const[size,setSize]=useState(null);
  if(!view||view==="loading")return <span className="ow-muted">Loading camera view…</span>;
  if(view==="none")return <span className="ow-muted">This camera view is no longer available.</span>;
  const box=faceBoxStyle(view.box,size);
  return <span style={{position:"relative",display:"inline-block",width:"100%",maxWidth:360}}>
    <img src={view.src} alt="Camera view of this sighting" style={{width:"100%",display:"block",borderRadius:6}} onLoad={e=>setSize([e.currentTarget.naturalWidth,e.currentTarget.naturalHeight])}/>
    {box&&<span aria-hidden="true" style={{position:"absolute",...box,border:"2px solid #f5b400",borderRadius:4,boxShadow:"0 0 0 1px rgba(0,0,0,.4)"}}/>}
  </span>;
}

function CheckList({title,note,rows,render,first,ctx}){
  const{views,showView,checkSighting,others,busy,canManage,tz}=ctx;
  if(!rows?.length)return null;
  return <Section first={first} title={title} count={rows.length} note={note}>
    <div className="ow-rows">{rows.map(s=><div key={s.id} style={{display:"grid",gap:8}}>
      <Row tone={s.status==="visitor"?"unknown":"warn"} title={s.status==="visitor"?"Visitor":(s.status==="possible"?"Possibly ":"")+(s.person||"someone on your list")}
        body={(s.camera||"Camera")+" · "+new Date(s.seen_at).toLocaleTimeString("en-PK",{timeZone:tz,hour:"numeric",minute:"2-digit"})}
        action={canManage?<span style={{display:"inline-flex",gap:8,flexWrap:"wrap",alignItems:"center"}}>
          {s.has_view&&!views[s.id]&&<button type="button" className="ow-btn quiet small" onClick={()=>showView(s)}>Show camera view</button>}
          {render(s)}
          <select aria-label="It is someone else on the list" value="" disabled={busy==="s:"+s.id} onChange={e=>{if(e.target.value)checkSighting(s,e.target.value)}}>
            <option value="">{s.status==="visitor"?"It is…":"Someone else…"}</option>
            {others.filter(p=>p.id!==s.person_id).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></span>:null}/>
      {views[s.id]&&<FaceView view={views[s.id]}/>}
    </div>)}</div>
  </Section>;
}

export const MAX_PHOTOS=8;
export function photoCountLabel(n){return n?(n+(n===1?" photo chosen":" photos chosen")+(n<3?" — 3 to 5 work best":"")):"No photos chosen yet"}
// Face photos chosen in the Add a person form, with a preview of each.
function PhotoPicker({files,onChange,disabled}){
  const urls=useMemo(()=>files.map(f=>{try{return URL.createObjectURL(f)}catch{return""}}),[files]);
  useEffect(()=>()=>urls.forEach(u=>{try{URL.revokeObjectURL(u)}catch{}}),[urls]);
  return <div style={{display:"grid",gap:8}}>
    <span style={{fontWeight:600}}>Face photos</span>
    <span className="ow-muted" style={{fontSize:13}}>Clear photos of the person's face: looking towards the camera, in good light, one person in each photo. A phone photo is fine. 3 to 5 photos from slightly different angles work best.</span>
    <div style={{display:"flex",gap:10,flexWrap:"wrap",alignItems:"center"}}>
      <label className="ow-btn small" style={{cursor:disabled?"default":"pointer"}}>Choose face photos
        <input id="person-photos" type="file" accept="image/*" multiple hidden disabled={disabled}
          onChange={e=>{onChange([...files,...e.target.files].slice(0,MAX_PHOTOS));e.target.value=""}}/></label>
      <span className="ow-muted" style={{fontSize:13}}>{photoCountLabel(files.length)}</span>
    </div>
    {files.length>0&&<div style={{display:"flex",gap:8,flexWrap:"wrap"}}>{files.map((f,i)=><span key={i} style={{position:"relative",display:"inline-block"}}>
      <img src={urls[i]} alt={"Face photo "+(i+1)} style={{width:72,height:72,objectFit:"cover",borderRadius:8,display:"block"}}/>
      <button type="button" aria-label={"Remove photo "+(i+1)} disabled={disabled} onClick={()=>onChange(files.filter((_,j)=>j!==i))}
        style={{position:"absolute",top:2,right:2,width:22,height:22,borderRadius:11,border:0,background:"rgba(0,0,0,.6)",color:"#fff",cursor:"pointer",lineHeight:"22px",padding:0}}>×</button>
    </span>)}</div>}
  </div>;
}

export default function CustomerPeople(){
  const[email,setEmail]=useState("");
  const[sites,setSites]=useState([]);
  const[siteId,setSiteId]=useState("");
  const[role,setRole]=useState("viewer");
  const[cameras,setCameras]=useState([]);
  const[settings,setSettings]=useState(null);
  const[people,setPeople]=useState(null);
  const[tab,setTab]=useState("people");
  const[day,setDay]=useState("");
  const[attendance,setAttendance]=useState(null);
  const[headcount,setHeadcount]=useState(null);
  const[possible,setPossible]=useState([]);
  const[checks,setChecks]=useState(null);
  const[accuracy,setAccuracy]=useState(null);
  const[views,setViews]=useState({});
  const[area,setArea]=useState(null);
  const[invites,setInvites]=useState([]);
  const[inviteForm,setInviteForm]=useState({role:"staff",days:14});
  const[sentPhotos,setSentPhotos]=useState({});
  const[period,setPeriod]=useState(7);
  const[productivity,setProductivity]=useState(null);
  const[signage,setSignage]=useState(false);
  const EMPTY_FORM={name:"",role:"staff",ref:"",cams:[],consent:false,note:"",photos:[]};
  const[form,setForm]=useState(EMPTY_FORM);
  const[busy,setBusy]=useState("");
  const[error,setError]=useState("");
  const[note,setNote]=useState("");

  const site=useMemo(()=>sites.find(s=>String(s.id)===String(siteId))||null,[sites,siteId]);
  const tz=site?.timezone||"Asia/Karachi";
  const canManage=role==="owner"||role==="admin";
  const cameraName=useCallback(id=>cameras.find(c=>String(c.id)===String(id))?.name||"Camera",[cameras]);

  useEffect(()=>{(async()=>{
    const g=await requireTenant();if(!g)return;
    setEmail(g.session.user.email||"");
    const me=await supabase().rpc("wl_my_role");setRole(me.error?"viewer":String(me.data||"viewer").toLowerCase());
    const r=await supabase().rpc("wl_sites");if(r.error){setError(say(r.error));return}
    const list=r.data||[];setSites(list);
    const want=new URLSearchParams(location.search).get("site")||selectedSiteId()||list[0]?.id||"";
    setSiteId(list.some(s=>String(s.id)===String(want))?want:(list[0]?.id||""));
  })()},[]);

  const loadSite=useCallback(async id=>{
    if(!id)return;
    setError("");setPeople(null);setSettings(null);
    const sb=supabase();
    const [st,pp,ctx]=await Promise.all([sb.rpc("wl_my_people_settings",{p_site_id:id}),sb.rpc("wl_my_people",{p_site_id:id}),sb.rpc("wl_ai_context",{p_site_id:id})]);
    if(st.error){setError(say(st.error));return}
    setSettings(st.data);setPeople(pp.error?[]:(pp.data||[]));
    if(st.data?.enabled){const iv=await sb.rpc("wl_my_people_invites",{p_site_id:id});setInvites(iv.error?[]:(iv.data||[]))}else setInvites([]);
    setCameras(((ctx.data?.cameras)||[]).filter(c=>c.monitor!==false&&c.id).map(c=>({id:c.id,name:c.name||("Camera "+c.channel)})));
    if(pp.error)setError(say(pp.error));
  },[]);
  useEffect(()=>{if(siteId){rememberSite(siteId,site?.name||"");setDay(localDate(tz));loadSite(siteId)}},[siteId,loadSite]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadToday=useCallback(async()=>{
    if(!siteId||!day)return;
    const sb=supabase();
    const [a,h,s]=await Promise.all([sb.rpc("wl_my_attendance",{p_site_id:siteId,p_date:day}),sb.rpc("wl_my_headcount",{p_site_id:siteId,p_date:day}),
                                     sb.rpc("wl_my_face_sightings",{p_site_id:siteId,p_date:day,p_status:"possible"})]);
    if(a.error){setError(say(a.error));return}
    setAttendance(a.data);setHeadcount(h.data||null);setPossible((s.data||[]).filter(x=>!x.confirmed));
  },[siteId,day]);
  const loadProductivity=useCallback(async()=>{
    if(!siteId)return;
    const r=await supabase().rpc("wl_my_people_productivity",{p_site_id:siteId,p_from:localDate(tz,-(period-1)),p_to:localDate(tz)});
    if(r.error){setError(say(r.error));return}
    setProductivity(r.data);
  },[siteId,period,tz]);
  const loadChecks=useCallback(async()=>{
    if(!siteId||!day)return;
    const sb=supabase();
    const [c,a]=await Promise.all([sb.rpc("wl_my_people_checks",{p_site_id:siteId,p_date:day}),sb.rpc("wl_my_people_accuracy",{p_site_id:siteId,p_days:30})]);
    if(c.error){setError(say(c.error));return}
    setChecks(c.data||{possible:[],names:[],visitors:[]});setAccuracy(a.error?null:a.data);
  },[siteId,day]);
  async function showView(s){
    if(views[s.id])return;
    setViews(v=>({...v,[s.id]:"loading"}));
    const r=await supabase().rpc("wl_my_face_view",{p_sighting_id:s.id});
    setViews(v=>({...v,[s.id]:r.data?.image_b64?{src:"data:"+(r.data.content_type||"image/jpeg")+";base64,"+r.data.image_b64,box:r.data.face_box}:"none"}));
  }
  async function checkSighting(s,personId){
    setBusy("s:"+s.id);setError("");
    const r=await supabase().rpc("wl_confirm_face_sighting",{p_sighting_id:s.id,p_person_id:personId});
    setBusy("");if(r.error){setError(say(r.error));return}
    setChecks(c=>c&&({...c,possible:c.possible.filter(x=>x.id!==s.id),names:c.names.filter(x=>x.id!==s.id),visitors:c.visitors.filter(x=>x.id!==s.id)}));
    const a=await supabase().rpc("wl_my_people_accuracy",{p_site_id:siteId,p_days:30});if(!a.error)setAccuracy(a.data);
  }
  const setStrictness=level=>act("strict",()=>supabase().rpc("wl_set_people_strictness",{p_site_id:siteId,p_level:level}),
    "Recognition is now "+(LEVELS.find(l=>l[0]===level)?.[1]||level).toLowerCase()+" at this site.");
  useEffect(()=>{if(tab==="today"&&settings?.enabled)loadToday()},[tab,loadToday,settings]);
  useEffect(()=>{if(tab==="checks"&&settings?.enabled)loadChecks()},[tab,loadChecks,settings]);
  useEffect(()=>{if(tab==="productivity"&&settings?.enabled)loadProductivity()},[tab,loadProductivity,settings]);

  async function act(label,fn,done){
    setBusy(label);setError("");setNote("");
    try{const r=await fn();if(r?.error){setError(say(r.error));return}if(done)setNote(done);await loadSite(siteId)}
    catch(e){setError(e.message||"That did not work.")}
    finally{setBusy("")}
  }
  const setModule=on=>act("module",()=>supabase().rpc("wl_set_people_module",{p_site_id:siteId,p_enabled:on,p_signage_confirmed:signage}),
    on?"People recognition is on for this site.":"People recognition is off for this site.");
  async function addPerson(e){
    e.preventDefault();
    if(!form.photos.length){setError("Add at least one clear photo of "+(form.name||"the person")+"'s face.");return}
    if(!form.consent){setError("Record the person's consent before adding them.");return}
    const name=form.name,photos=form.photos;let created=false,added=0,failed="";
    await act("add",async()=>{
      const r=await supabase().rpc("wl_add_person",{p_display_name:name,p_role:form.role,p_employee_ref:form.ref||null,
        p_site_ids:null,p_work_camera_ids:form.cams,p_consent:true,p_consent_note:form.note||null});
      if(r.error)return r;
      created=true;
      for(const f of photos){
        try{const b64=await fileToJpegB64(f);const u=await supabase().rpc("wl_add_person_photo",{p_person_id:r.data,p_image_b64:b64});
          if(u.error){failed=say(u.error);break}added++}
        catch(err){failed=err.message||"A photo could not be read.";break}
      }
      setForm(EMPTY_FORM);
      return null;
    },null);
    if(!created)return;
    if(failed)setError(name+" was added with "+added+(added===1?" photo":" photos")+". "+failed+" Add the other photos from their row below.");
    else setNote(name+" added with "+added+(added===1?" photo":" photos")+". WatchLog checks each photo within a minute; "+name+" then shows as ready to be recognised.");
  }
  async function addPhotos(person,files){
    const list=[...(files||[])].slice(0,8);if(!list.length)return;
    await act("photos:"+person.id,async()=>{
      for(const f of list){const b64=await fileToJpegB64(f);const r=await supabase().rpc("wl_add_person_photo",{p_person_id:person.id,p_image_b64:b64});if(r.error)return r}
      return null;
    },list.length+(list.length===1?" photo":" photos")+" added for "+person.name+". WatchLog checks each one within a minute.");
  }
  const createInvite=()=>act("invite",()=>supabase().rpc("wl_create_people_invite",{p_site_id:siteId,p_role:inviteForm.role,p_days:Number(inviteForm.days),p_label:null}),
    "Invite link ready. Copy it or share it on WhatsApp below.");
  const revokeInvite=i=>{if(window.confirm("Close this link? Anyone who has not used it yet will need a new one."))act("revoke:"+i.id,()=>supabase().rpc("wl_revoke_people_invite",{p_invite_id:i.id}),"Link closed.")};
  async function copyInvite(i){const url=joinUrl(i.token,location.origin);try{await navigator.clipboard.writeText(url);setNote("Link copied.")}catch{setNote(url)}}
  async function showSent(p){
    if(sentPhotos[p.id])return;
    setSentPhotos(x=>({...x,[p.id]:"loading"}));
    const r=await supabase().rpc("wl_my_person_photos",{p_person_id:p.id});
    setSentPhotos(x=>({...x,[p.id]:r.error?"none":(r.data||[]).map(f=>({id:f.id,status:f.status,src:"data:"+(f.content_type||"image/jpeg")+";base64,"+f.image_b64}))}));
  }
  const approve=p=>act("review:"+p.id,()=>supabase().rpc("wl_review_self_enrolment",{p_person_id:p.id,p_approve:true,p_work_camera_ids:null}),
    p.name+" approved. WatchLog recognises them from now; set their work area from their row.");
  const reject=p=>{if(window.confirm("Reject "+p.name+"? What they sent, photos included, is deleted."))act("review:"+p.id,()=>supabase().rpc("wl_review_self_enrolment",{p_person_id:p.id,p_approve:false,p_work_camera_ids:null}),p.name+" rejected and deleted.")};
  const saveArea=()=>act("area:"+area.id,()=>supabase().rpc("wl_update_person",{p_person_id:area.id,p_work_camera_ids:area.cams}),
    "Work area saved.").then(()=>setArea(null));
  async function copySign(){try{await navigator.clipboard.writeText(SIGN_TEXT);setNote("Sign text copied.")}catch{setNote("Select the text and copy it.")}}
  const signBlock=<div style={{display:"grid",gap:8}}>
    <blockquote style={{margin:0,padding:"10px 14px",borderLeft:"3px solid currentColor",opacity:.9}}>{SIGN_TEXT}</blockquote>
    <div><button type="button" className="ow-btn quiet small" onClick={copySign}>Copy sign text</button></div></div>;
  const removePerson=p=>{if(window.confirm("Remove "+p.name+"? Their photos, face data and sightings are deleted."))act("remove:"+p.id,()=>supabase().rpc("wl_remove_person",{p_person_id:p.id}),p.name+" removed.")};

  const waiting=(people||[]).filter(p=>p.enrol_status==="pending");
  const listed=(people||[]).filter(p=>p.enrol_status!=="pending");
  const others=listed.filter(p=>Number(p.templates)>0||p.role==="staff");
  const ctx={views,showView,checkSighting,others,busy,canManage,tz};
  const enabled=Boolean(settings?.enabled);
  const staff=listed.filter(p=>p.role==="staff");
  const ready=listed.filter(p=>Number(p.templates)>0).length;

  const summary=enabled&&people?<Summary items={[
    {value:String(listed.length),label:"People on the list"},
    {value:String(ready),label:"Ready to be recognised"},
    {value:headcount?String(headcount.staff_on_site_now??"—"):"—",label:"Staff on site now"},
  ]}/>:null;

  return <OwnerPage active="People" email={email} siteId={siteId}
    kicker={["People",site?.name]} title={"People at "+(site?.name||"this site")}
    actions={<SiteSelect sites={sites} value={siteId} onChange={id=>{setSiteId(id);history.replaceState(null,"","/people/?site="+encodeURIComponent(id))}}/>}
    summary={summary}>
    {error&&<Notice tone="bad">{error}</Notice>}
    {note&&<Notice>{note}</Notice>}
    {!canManage&&<Notice>Only an owner or admin can see and manage people.</Notice>}
    {!settings?<Loading label="Loading people"/>:!enabled?<>
      <Lead tone="unknown" title="Recognise your staff, count visitors and see attendance"
        body="WatchLog recognises the people you add, from your cameras. You get attendance, headcount and time in work areas. Everyone not on your list is counted as a visitor and never named."/>
      <Section first title="How it works">
        <ol style={{margin:0,paddingLeft:20,display:"grid",gap:6,maxWidth:640}}>
          <li>Put up the sign at each entrance and turn people recognition on below.</li>
          <li>Add each person: their name, 3 to 5 clear photos of their face, and their written consent.</li>
          <li>WatchLog recognises them on your cameras and fills in attendance, headcount and productivity. Everyone else is counted as a visitor and never named.</li>
        </ol>
      </Section>
      <Section title="Turn on people recognition for this site">
        <div style={{display:"grid",gap:10,maxWidth:640}}>
          <p className="ow-muted" style={{margin:0}}>Before you turn it on, tell people at each entrance that WatchLog recognises staff (a sign at the door is enough). Only people who have given their written consent are added.</p>
          <p style={{margin:0,fontWeight:600}}>Text for the sign at each entrance</p>
          {signBlock}
          <label style={{display:"flex",gap:8,alignItems:"flex-start"}}><input id="people-signage" type="checkbox" checked={signage} onChange={e=>setSignage(e.target.checked)}/>
            <span>People are told at each entrance that WatchLog recognises staff.</span></label>
          <div><button type="button" className="ow-btn" disabled={!canManage||!signage||busy==="module"} aria-busy={busy==="module"} onClick={()=>setModule(true)}>Turn on</button></div>
        </div>
      </Section>
    </>:<>
      <div className="ow-tabs" role="tablist" aria-label="People views">{TABS.map(([k,l])=><button key={k} type="button" role="tab" aria-selected={tab===k} className="ow-tab" onClick={()=>setTab(k)}>{l}</button>)}</div>

      {tab==="people"&&<>
        {waiting.length>0&&<Section first title="Waiting for your approval" count={waiting.length} note="Sent by your staff through an invite link. Check the photos are really them, then approve or reject.">
          <div className="ow-rows">{waiting.map(p=><div key={p.id} style={{display:"grid",gap:8}}>
            <Row tone="warn" title={p.name} body={waitingLine(p)}
              meta={["Sent "+new Date(p.created_at).toLocaleString("en-PK",{timeZone:tz,day:"numeric",month:"short",hour:"numeric",minute:"2-digit"}),"Consent given on the link"]}
              action={canManage?<span style={{display:"inline-flex",gap:8,flexWrap:"wrap"}}>
                {!sentPhotos[p.id]&&<button type="button" className="ow-btn quiet small" onClick={()=>showSent(p)}>Show photos</button>}
                <button type="button" className="ow-btn small" disabled={busy==="review:"+p.id} onClick={()=>approve(p)}>Approve</button>
                <button type="button" className="ow-btn quiet small danger" disabled={busy==="review:"+p.id} onClick={()=>reject(p)}>Reject</button></span>:null}/>
            {sentPhotos[p.id]==="loading"?<span className="ow-muted">Loading photos…</span>:sentPhotos[p.id]==="none"?<span className="ow-muted">The photos could not be loaded.</span>
              :Array.isArray(sentPhotos[p.id])&&<div style={{display:"flex",gap:8,flexWrap:"wrap"}}>{sentPhotos[p.id].map(f=><img key={f.id} src={f.src} alt={"Photo sent by "+p.name}
                title={f.status==="enrolled"?"Clear face":f.status==="pending"?"Being checked":"No clear single face"}
                style={{width:96,height:96,objectFit:"cover",borderRadius:8,outline:f.status==="enrolled"?"2px solid #1f9d55":f.status==="pending"?"none":"2px solid #d64545"}}/>)}</div>}
          </div>)}</div>
        </Section>}
        <Section first={!waiting.length} title="Invite your staff to add themselves" note="Send a link on WhatsApp or by email. Each person adds their name, face photos and consent on their phone; you approve them here.">
          <div style={{display:"grid",gap:10,maxWidth:640}}>
            <div style={{display:"flex",gap:12,flexWrap:"wrap",alignItems:"end"}}>
              <label>For<select id="invite-role" value={inviteForm.role} onChange={e=>setInviteForm({...inviteForm,role:e.target.value})}><option value="staff">Staff</option><option value="regular_visitor">Regular visitors</option></select></label>
              <label>Open for<select id="invite-days" value={inviteForm.days} onChange={e=>setInviteForm({...inviteForm,days:Number(e.target.value)})}><option value={7}>7 days</option><option value={14}>14 days</option><option value={30}>30 days</option></select></label>
              <button type="button" className="ow-btn" disabled={!canManage||busy==="invite"} aria-busy={busy==="invite"} onClick={createInvite}>Create invite link</button>
            </div>
            {invites.filter(i=>i.active).length>0&&<div className="ow-rows">{invites.filter(i=>i.active).map(i=><Row key={i.id} compact tone="ok"
              title={(i.role==="staff"?"Staff":"Regular visitors")+" link"}
              body={"Open until "+new Date(i.expires_at).toLocaleDateString("en-PK",{timeZone:tz,day:"numeric",month:"short"})+" · "+i.submitted+(Number(i.submitted)===1?" person sent":" people sent")+" their details"+(Number(i.waiting)?" · "+i.waiting+" waiting for you":"")}
              action={canManage?<span style={{display:"inline-flex",gap:8,flexWrap:"wrap"}}>
                <button type="button" className="ow-btn small" onClick={()=>copyInvite(i)}>Copy link</button>
                <a className="ow-btn quiet small" href={whatsappHref(joinUrl(i.token,typeof location!=="undefined"?location.origin:""),site?.tenant_name||null)} target="_blank" rel="noopener noreferrer">Share on WhatsApp</a>
                <button type="button" className="ow-btn quiet small danger" disabled={busy==="revoke:"+i.id} onClick={()=>revokeInvite(i)}>Close link</button></span>:null}/>)}</div>}
          </div>
        </Section>
        <Section title="Add a person" note="Name, face photos and their written consent. Staff and regular visitors.">
          <form onSubmit={addPerson} style={{display:"grid",gap:10,maxWidth:640}}>
            <label>Name<input id="person-name" required maxLength={80} value={form.name} onChange={e=>setForm({...form,name:e.target.value})}/></label>
            <div style={{display:"flex",gap:12,flexWrap:"wrap"}}>
              <label>Role<select id="person-role" value={form.role} onChange={e=>setForm({...form,role:e.target.value})}><option value="staff">Staff</option><option value="regular_visitor">Regular visitor</option></select></label>
              <label>Employee ID (optional)<input id="person-ref" maxLength={40} value={form.ref} onChange={e=>setForm({...form,ref:e.target.value})}/></label>
            </div>
            {form.role==="staff"&&cameras.length>0&&<fieldset style={{border:0,padding:0,margin:0}}><legend className="ow-muted" style={{fontSize:13}}>Work area — the cameras that show their desk, counter or workplace</legend>
              <div style={{display:"flex",gap:"6px 14px",flexWrap:"wrap"}}>{cameras.map(c=><label key={c.id} style={{display:"flex",gap:6}}><input type="checkbox" checked={form.cams.includes(c.id)} onChange={e=>setForm({...form,cams:e.target.checked?[...form.cams,c.id]:form.cams.filter(x=>x!==c.id)})}/>{c.name}</label>)}</div></fieldset>}
            <PhotoPicker files={form.photos} disabled={!canManage||busy==="add"} onChange={photos=>setForm(f=>({...f,photos}))}/>
            <label style={{display:"flex",gap:8,alignItems:"flex-start"}}><input id="person-consent" type="checkbox" checked={form.consent} onChange={e=>setForm({...form,consent:e.target.checked})}/>
              <span>This person has given written consent to be recognised by WatchLog.</span></label>
            <label>Consent note (optional)<input id="person-note" maxLength={300} placeholder="For example: signed form on file, 6 Nov" value={form.note} onChange={e=>setForm({...form,note:e.target.value})}/></label>
            <div><button type="submit" className="ow-btn" disabled={!canManage||busy==="add"} aria-busy={busy==="add"}>{busy==="add"?"Adding…":"Add person"}</button></div>
          </form>
        </Section>
        <Section title="People on the list" count={listed.length||null} note="Each person needs at least one clear photo of their face before WatchLog can recognise them. Add more photos any time from their row; a person seen as a visitor can also be named on Check names.">
          {!listed.length?<Empty title="Nobody is on the list yet.">Add your staff above with 3 to 5 clear photos of each face.</Empty>
          :<div className="ow-rows">{listed.map(p=><Row key={p.id} tone={Number(p.templates)>0?"ok":"warn"} title={p.name}
              body={[p.role==="staff"?"Staff":"Regular visitor",p.employee_ref?("ID "+p.employee_ref):null,
                     Number(p.templates)>0?"Ready to be recognised":"Needs a clear photo",photoProblem(p)].filter(Boolean).join(" · ")}
              meta={[p.photos+(Number(p.photos)===1?" photo":" photos"),p.last_seen?("Last seen "+new Date(p.last_seen).toLocaleString("en-PK",{timeZone:tz,day:"numeric",month:"short",hour:"numeric",minute:"2-digit"})):"Not seen yet",
                     (p.work_camera_ids||[]).length?("Work area: "+p.work_camera_ids.map(cameraName).join(", ")):null].filter(Boolean)}
              action={canManage?<span style={{display:"inline-flex",gap:8,flexWrap:"wrap"}}>
                <label className={Number(p.templates)>0?"ow-btn quiet small":"ow-btn small"} style={{cursor:"pointer"}}>{busy==="photos:"+p.id?"Adding…":"Add face photos"}<input type="file" accept="image/*" multiple hidden onChange={e=>{addPhotos(p,e.target.files);e.target.value=""}}/></label>
                {p.role==="staff"&&cameras.length>0&&<button type="button" className="ow-btn quiet small" onClick={()=>setArea(area?.id===p.id?null:{id:p.id,cams:[...(p.work_camera_ids||[])]})}>Work area</button>}
                <button type="button" className="ow-btn quiet small danger" disabled={busy==="remove:"+p.id} onClick={()=>removePerson(p)}>Remove</button></span>:null}/>)}</div>}
          {area&&<fieldset style={{border:0,padding:"10px 0 0",margin:0,display:"grid",gap:8}}>
            <legend className="ow-muted" style={{fontSize:13}}>{"Work area for "+((people||[]).find(x=>x.id===area.id)?.name||"this person")+" — the cameras that show their desk, counter or workplace"}</legend>
            <div style={{display:"flex",gap:"6px 14px",flexWrap:"wrap"}}>{cameras.map(c=><label key={c.id} style={{display:"flex",gap:6}}><input type="checkbox" checked={area.cams.includes(c.id)} onChange={e=>setArea({...area,cams:e.target.checked?[...area.cams,c.id]:area.cams.filter(x=>x!==c.id)})}/>{c.name}</label>)}</div>
            <div style={{display:"flex",gap:8}}><button type="button" className="ow-btn small" disabled={busy==="area:"+area.id} onClick={saveArea}>Save work area</button>
              <button type="button" className="ow-btn quiet small" onClick={()=>setArea(null)}>Cancel</button></div></fieldset>}
        </Section>
        <Section title="People recognition" note={site?.name}>
          <div className="ow-rows"><Row compact tone="ok" title="On for this site" body="Faces are matched only against your own list. Everyone else is counted as a visitor and never named."
            action={canManage?<button type="button" className="ow-btn quiet small" disabled={busy==="module"} onClick={()=>setModule(false)}>Turn off</button>:null}/></div>
          <div style={{marginTop:12,maxWidth:640}}><p style={{margin:"0 0 8px",fontWeight:600}}>Text for the sign at each entrance</p>{signBlock}</div>
        </Section>
      </>}

      {tab==="today"&&<>
        <div style={{display:"flex",gap:10,alignItems:"end",margin:"4px 0 14px"}}><label>Day<input id="people-day" type="date" value={day} max={localDate(tz)} onChange={e=>setDay(e.target.value)}/></label></div>
        {!attendance?<Loading label="Loading attendance"/>:<>
          <Summary items={[
            {value:String(headcount?.staff_today??0)+" of "+staff.length,label:"Staff seen"},
            {value:String(headcount?.visitors_today??0),label:"Visitors"},
            {value:attendance.open&&attendance.close?attendance.open+"–"+attendance.close:"Not set",label:"Working hours"},
          ]}/>
          {possible.length>0&&<Section first title="Is this right?" count={possible.length} note="WatchLog was not sure who these were.">
            <div className="ow-rows"><Row compact tone="warn" title={possible.length+(possible.length===1?" sighting needs":" sightings need")+" your check"}
              body="See each camera view and confirm or correct. WatchLog learns the face."
              action={<button type="button" className="ow-btn small" onClick={()=>setTab("checks")}>Check names</button>}/></div>
          </Section>}
          <Section first={!possible.length} title="Attendance" note={(attendance.working_day?"Working day":"Not a working day")+" · times are site time"}>
            {!(attendance.people||[]).length?<Empty title="No staff on the list yet.">Add staff on the People tab.</Empty>
            :<div className="ow-scroll-x" role="region" aria-label="Attendance" tabIndex={0}><table className="ow-table">
              <thead><tr><th>Name</th><th>Arrived</th><th>Left</th><th>Time on site</th><th>This month</th><th></th></tr></thead>
              <tbody>{attendance.people.map(p=><tr key={p.person_id}><td><b>{p.name}</b></td><td>{p.arrived||"—"}</td><td>{p.left||"—"}</td><td>{minutesLabel(p.minutes_on_site)}</td><td>{monthLine(p,attendance)}</td>
                <td><Status tone={!p.present?"unknown":p.late||p.left_early?"warn":"ok"}>{attendanceNote(p)}</Status></td></tr>)}</tbody></table></div>}
          </Section>
          <Section title="Headcount by hour" note="Staff and visitors seen in each hour · a visitor is counted once a day">
            {(headcount?.hours||[]).length?<Bars height={120} question="Staff seen each hour" series={(headcount.hours||[]).map(h=>({label:String(h.hour).padStart(2,"0"),value:Number(h.staff)||0,title:h.staff+" staff, "+h.visitors+" visitors"}))}/>
            :<Empty title="Nobody recognised on this day yet."/>}
          </Section>
        </>}
      </>}

      {tab==="productivity"&&<>
        <div style={{display:"flex",gap:10,alignItems:"end",margin:"4px 0 14px"}}><label>Period<select id="people-period" value={period} onChange={e=>setPeriod(Number(e.target.value))}><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option></select></label></div>
        {!productivity?<Loading label="Loading productivity"/>:<>
        {staffedLine(productivity)&&<Summary items={[staffedLine(productivity),{value:String(productivity.working_days),label:"Working days"}]}/>}
        <Section first title="Time on site and in work areas" note={productivity.working_days+" working days · time in work area counts the quarter-hours a person was seen at their work-area cameras"}>
          {!(productivity.people||[]).length?<Empty title="No staff on the list yet."/>
          :<div className="ow-scroll-x" role="region" aria-label="Productivity" tabIndex={0}><table className="ow-table">
            <thead><tr><th>Name</th><th>Days present</th><th>Hours on site</th><th>In working hours</th><th>In work area</th><th>Longest away from work area</th><th>After hours</th></tr></thead>
            <tbody>{productivity.people.map(p=><tr key={p.person_id}><td><b>{p.name}</b></td><td>{p.days_present} of {productivity.working_days}</td>
              <td>{Number(p.hours_on_site).toFixed(1)}</td><td>{p.hours_in_working_hours==null?"—":Number(p.hours_in_working_hours).toFixed(1)}</td>
              <td>{p.work_area_set?Number(p.hours_in_work_area).toFixed(1):<span className="ow-muted">Set a work area</span>}</td>
              <td>{p.work_area_set?minutesLabel(p.longest_away_minutes):"—"}</td>
              <td>{minutesLabel(p.after_hours_minutes)}</td></tr>)}</tbody></table></div>}
        </Section></>}
      </>}

      {tab==="checks"&&<>
        <div style={{display:"flex",gap:10,alignItems:"end",margin:"4px 0 14px"}}><label>Day<input id="checks-day" type="date" value={day} max={localDate(tz)} onChange={e=>setDay(e.target.value)}/></label></div>
        {accuracy&&(()=>{const lead=accuracyLead(accuracy);return <Lead tone={lead.tone} title={lead.title} body={lead.body}/>})()}
        {accuracy&&<Summary items={[
          {value:String(accuracy.names_checked??0),label:"Names checked",note:"last "+accuracy.days+" days"},
          {value:String(accuracy.names_wrong??0),label:"Wrong names"},
          {value:String(accuracy.staff_missed??0),label:"Staff counted as visitors"},
        ]}/>}
        {!checks?<Loading label="Loading sightings to check"/>:<>
          {!checks.possible.length&&!checks.names.length&&!checks.visitors.length&&<Empty title="Nothing to check for this day."/>}
          <CheckList ctx={ctx} first title="Is this right?" note="WatchLog was not sure. Confirm or correct, and it learns the face." rows={checks.possible}
            render={s=><><button type="button" className="ow-btn small" disabled={busy==="s:"+s.id} onClick={()=>checkSighting(s,s.person_id)}>{"Yes, "+(s.person||"them")}</button>
              <button type="button" className="ow-btn quiet small" disabled={busy==="s:"+s.id} onClick={()=>checkSighting(s,null)}>Not on my list</button></>}/>
          <CheckList ctx={ctx} title="Check these names" note="A few of this day's named sightings. Tell WatchLog when a name is wrong." rows={checks.names}
            render={s=><><button type="button" className="ow-btn small" disabled={busy==="s:"+s.id} onClick={()=>checkSighting(s,s.person_id)}>Right</button>
              <button type="button" className="ow-btn quiet small" disabled={busy==="s:"+s.id} onClick={()=>checkSighting(s,null)}>Not on my list</button></>}/>
          <CheckList ctx={ctx} title="Check these visitors" note="One sighting of each visitor. Tell WatchLog if a visitor is someone on your list." rows={checks.visitors}
            render={s=><button type="button" className="ow-btn quiet small" disabled={busy==="s:"+s.id} onClick={()=>checkSighting(s,null)}>Visitor, right</button>}/>
        </>}
        <Section title="How sure WatchLog must be before naming someone" note={site?.name}>
          <div style={{display:"grid",gap:10,maxWidth:640}}>
            <label>Recognition<select id="people-strictness" value={settings?.strictness||"standard"} disabled={!canManage||busy==="strict"} onChange={e=>setStrictness(e.target.value)}>
              {LEVELS.map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
            <p className="ow-muted" style={{margin:0}}>Stricter names fewer people but is wrong less often. Looser names more people and asks you to check fewer.</p>
            {suggestionText(accuracy)&&<Notice tone={accuracy?.suggest==="stricter"?"bad":undefined}>{suggestionText(accuracy)}
              {(accuracy.suggest==="stricter"||accuracy.suggest==="looser")&&canManage&&<> <button type="button" className="ow-btn small" disabled={busy==="strict"}
                onClick={()=>setStrictness(nextLevel(settings?.strictness,accuracy.suggest))}>{accuracy.suggest==="stricter"?"Make it stricter":"Make it looser"}</button></>}</Notice>}
          </div>
        </Section>
      </>}
    </>}
  </OwnerPage>;
}
