import {securitySummary,incidentLink} from "./security-summary.mjs";
import s from "./daily-brief.module.css";

export default function FactorySecurity({board,site,date,retry}){
 const {total,rows,remaining}=securitySummary(board,site);
 const views=board?.site?.site_id===site?board.rows.filter(c=>!c.restricted):[];
 const health="/site-health/?"+new URLSearchParams({site});
 return <section aria-label="Factory security">
  <div className={s.bar}><h2>Security and reliability now</h2>
   <button type="button" className="ow-btn quiet small" onClick={retry}>Refresh status</button>
  </div>
  <div className={s.pair}>
   <a href={incidentLink(site)}><span>Unresolved · all dates</span><strong>{total??"Unknown"}</strong></a>
   <a href={health}><span>Recent views · 24h</span><strong>{views.length?views.filter(c=>c.recent).length+" / "+views.length:"Unknown"}</strong></a>
  </div>
  {total==null&&<p role="status">Refresh to verify the incident count.</p>}
  {!!rows.length&&<details className={s.alerts}>
    <summary>Unresolved by camera · {rows.length} {rows.length===1?"view":"views"}</summary>
    {rows.map(c=><a key={c.id} href={incidentLink(site,{camera:c.id})}>
      <b>{c.name}</b><small>{c.device} · Ch {c.channel}</small>
      <span aria-hidden="true"><i style={{width:100*c.open/total+"%"}}/></span>
      <strong>{c.open}</strong>
    </a>)}
  </details>}
  {total>0&&remaining===null&&<p>Camera breakdown incomplete.</p>}
  {remaining>0&&<p>{remaining} outside the listed views.</p>}
  <nav className={s.links} aria-label="Security lists">
   <a href={incidentLink(site)}>Open unresolved list</a>
   <a href={incidentLink(site,{date})}>Incident history · {date}</a>
  </nav>
  <p>Lists cover incidents opened in the last 90 days. Select an incident to check evidence.</p>
 </section>
}
