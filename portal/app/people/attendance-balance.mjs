export function attendanceBalance(values){
 if(!Array.isArray(values)||values.length!==4)return null;
 if(values.some(n=>!Number.isSafeInteger(n)||n<0||n>100000))return null;
 const [scheduled,present,absent,unresolved]=values;
 const total=present+absent+unresolved;
 const gap=scheduled-total;
 return {scheduled,total,gap,label:gap>0?gap+" short of scheduled":gap<0?(-gap)+" over scheduled":"Counts match"};
}
