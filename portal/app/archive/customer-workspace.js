"use client";
import {OwnerPage,Lead,Notice,Section,Empty,Loading} from "../owner/ui";
import useSavedVideo from "./use-saved-video";
import SavedVideoForm from "./saved-video-form";
import SavedVideoHistory from "./saved-video-history";
import SavedVideoDetail from "./saved-video-detail";
import styles from "./archive.module.css";

export default function CustomerArchive(){
  const v=useSavedVideo();
  const tz=v.site?.timezone;
  const pending=(v.items||[]).filter(x=>["requested","locating","retrieving","analyzing"].includes(x.status)).length;
  return <OwnerPage active="Archive" email={v.email} siteId={v.siteId}
    kicker={["Saved Video",tz?"Site time "+tz.replace(/^.*\//,"").replace(/_/g," "):null]}
    title={`Find earlier activity at ${v.site?.name||"this site"}`}>
    {v.error&&<Notice tone="bad">{v.error} <button type="button" className="ow-btn quiet" onClick={v.retry}>Retry</button></Notice>}
    {v.available&&pending>0&&<Lead tone="unknown" title={pending+" saved-video search"+(pending===1?" is":"es are")+" in progress"} body="Results appear under Recent searches when ready."/>}
    {v.checking?<Loading label="Checking saved video and recent searches"/>:<div className={styles.grid}>
      <SavedVideoForm v={v}/>
      {v.historyReady?<SavedVideoHistory items={v.items} onOpen={v.open} timeZone={tz}/>:<Section first title="Recent searches"><Empty title="Search history not confirmed"/></Section>}
    </div>}
    <SavedVideoDetail detail={v.detail} onClose={()=>v.setDetail(null)} timeZone={tz}/>
  </OwnerPage>;
}
