import Mark from "../mark";
import RichText from "../rich-text";
import CustomerCard from "./customer-card";
import CustomerActions from "./customer-actions";
import CustomerClip from "./customer-clip";

export default function CustomerMessage({message,siteId,timezone,styles}){
  const cards=message.payload?.cards||[],clips=message.payload?.clips||[],actions=message.payload?.proposed_actions||[],isUser=message.role==="user";
  return <div className={`${styles.message} ${isUser?styles.user:styles.assistant}`}>
    {!isUser&&<div className={styles.avatar}><Mark size={24}/></div>}
    <div className={styles.messageBody}>
      {isUser
        ? <div className={styles.messageText}>{message.content}</div>
        : <RichText text={message.content} className={styles.messageText}/>}
      {cards.map((c,i)=><CustomerCard card={c} siteId={siteId} styles={styles} key={i}/>)}
      {clips.map(c=><CustomerClip clip={c} timezone={timezone} styles={styles} key={c.request_id}/>)}
      <CustomerActions actions={actions} siteId={siteId} styles={styles}/>
    </div>
  </div>;
}
