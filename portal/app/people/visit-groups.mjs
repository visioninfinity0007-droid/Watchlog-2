export const visitKinds={visitor:"Visitor",temporary_worker:"Temporary worker",contractor:"Contractor",recruitment:"Recruitment visitor",other:"Other approved visit"};

export function visitGroups(records){
 const groups=new Map(Object.entries(visitKinds).map(([key,label])=>[key,{key,label,count:0,pending:0}]));
 for(const row of records){
   const group=groups.get(row.category);
   if(!group)throw Error("Unknown visit type");
   group.count++;
   if(row.departed_at===null)group.pending++;
 }
 return [...groups.values()].filter(g=>g.count);
}

export function visitPage(records,{kind="",pending=false,query="",page=0}={}){
 const needle=query.trim().toLowerCase();
 const matches=records.filter(r=>(!kind||r.category===kind)&&(!pending||r.departed_at===null)&&String(r.id).toLowerCase().includes(needle));
 const pages=Math.ceil(matches.length/10);
 const index=Math.min(Math.max(0,page),Math.max(0,pages-1));
 return {items:matches.slice(index*10,index*10+10),matched:matches.length,index,pages};
}
