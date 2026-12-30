// Display the approved calendar independently of legacy recognition calculations.
export function approvedHours(data,site,date){
 if(!site||!date||data?.schema!=="business-day-v2"||data.site_id!==site||
    data.date!==date||data.source!=="approved_calendar"||!data.timezone)return null;
 if(data.state==="closed")return "Closed";
 if(data.state!=="scheduled"||!Array.isArray(data.windows)||!data.windows.length)return null;
 try{
  const format=new Intl.DateTimeFormat("en-GB",{timeZone:data.timezone,hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
  const day=new Intl.DateTimeFormat("sv-SE",{timeZone:data.timezone});
  const hours=[];
  let end=-Infinity;
  for(const w of data.windows){
   const a=Date.parse(w?.from),b=Date.parse(w?.to);
   if(!(a>=end&&b>a)||day.format(a)!==date)return null;
   hours.push(format.format(a)+"–"+format.format(b)+(day.format(b)===date?"":" (+1)"));
   end=b;
  }
  return hours.join(", ");
 }catch{return null}
}
