import {withSite} from "../site-context";
const ROUTES={navigate:"/ai/",setup_context:"/setup/",setup_camera:"/setup/",watchlog_rule:"/analytics/studio/",site_control_proposal:"/site-control/"};
const NAV_PATHS=new Set(["/ai/","/setup/","/reports/","/incidents/","/site-health/","/control-room/","/analytics/","/analytics/studio/","/analytics/schedules/","/site-control/","/settings/"]);
function actionPath(a){const href=String(a?.data?.href||"");return a.kind==="navigate"&&(NAV_PATHS.has(href)||/^\/reports\/\?view=yesterday(?:&date=\d{4}-\d{2}-\d{2})?$/.test(href))?href:ROUTES[a.kind]}
export default function CustomerActions({actions=[],siteId,styles}){const safe=(Array.isArray(actions)?actions:[]).filter(a=>ROUTES[a?.kind]).slice(0,4);if(!safe.length)return null;return <div className={styles.suggestionRow}>{safe.map((a,i)=><a key={`${a.kind}-${i}`} href={withSite(actionPath(a),siteId)}>{a.label||"Continue"} →</a>)}</div>}
