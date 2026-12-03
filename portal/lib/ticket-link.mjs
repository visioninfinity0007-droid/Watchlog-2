// Notification destinations are structured identifiers, never arbitrary return URLs.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const positive=/^[1-9][0-9]{0,18}$/;
const maxTicket=9223372036854775807n;
function validTicket(value){return typeof value==="string"&&positive.test(value)&&BigInt(value)<=maxTicket;}
function pair(search,siteKey,ticketKey){
 const q=new URLSearchParams(search);
 if(q.getAll(siteKey).length!==1||q.getAll(ticketKey).length!==1)return null;
 const site=q.get(siteKey),ticket=q.get(ticketKey);
 if(!uuid.test(site)||!validTicket(ticket))return null;
 return {site:site.toLowerCase(),ticket};
}
export function ticketLinkFromSearch(search){return pair(search,"site","ticket");}
export function ticketLoginPath(search){
 const dest=ticketLinkFromSearch(search);
 return dest?"/login/?"+new URLSearchParams({return_ticket_site:dest.site,return_ticket_id:dest.ticket}):"/login/";
}
export function ticketAfterLogin(search){
 const dest=pair(search,"return_ticket_site","return_ticket_id");
 return dest?"/admin/tickets/?"+new URLSearchParams(dest):"/";
}
export function ticketMatchesId(value,expected){
 const id=typeof value==="string"?value:Number.isSafeInteger(value)?String(value):null;
 return validTicket(id)&&id===expected;
}
