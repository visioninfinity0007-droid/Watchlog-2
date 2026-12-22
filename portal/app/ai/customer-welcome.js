import {prompts} from "./customer-prompts";
export default function CustomerWelcome({site,ctx,send,styles,factory}){
 const questions=factory?[
  "Which issues need attention first?",
  "Where did activity change during the last completed shift?",
  "Which areas had gaps in monitoring?",
  "What should I check against the gate register?"
 ]:prompts(ctx,site?.name);
 return <div className={styles.welcome}>
  <span className={styles.welcomeKicker}>Ask WatchLog</span>
  <h1>Ask WatchLog about {site?.name||"your site"}</h1>
  <p>{factory?"Check the shift handover, investigate exceptions or review coverage.":"Answers come from this site's verified monitoring, reports and evidence."}</p>
  <div className={styles.starters}>{questions.map(x=><button type="button" key={x} onClick={()=>send(x)}>{x}<span>→</span></button>)}</div>
 </div>
}
