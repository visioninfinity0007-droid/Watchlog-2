import {aggregateDay} from "./business-day-rollup.mjs";
function testDay(aggregateDay){
 const scope={tenantId:"t1",siteId:"s1",category:"restaurant",configVersion:"7",businessDate:"2026-11-30"};
 const partitions=[{startUtc:"2026-11-30T23:15:00Z",endUtc:"2026-12-01T00:00:00Z"},{startUtc:"2026-12-01T00:00:00Z",endUtc:"2026-12-01T00:45:00Z"}];
 const metricSpecs=[{key:"peak",unit:"people",aggregation:"peak"},{key:"avg",unit:"people",aggregation:"sample_mean"},{key:"cross",unit:"crossings",aggregation:"distinct_events"}];
 const receipts=partitions.map((p,i)=>({...scope,...p,status:"complete",receiptId:"r"+i,inputRevision:"v1",metrics:[{...metricSpecs[0],value:i+3,status:"qualified"},{...metricSpecs[1],value:i?8:2,sampleCount:i?3:1,status:"qualified"},{...metricSpecs[2],value:1,eventKeys:["event-a"],status:"qualified"}],incidents:[{id:"ticket-1",severity:i?"high":"low",evidenceIds:["f"+i]}]}));
 const input={...scope,windows:[{startUtc:partitions[0].startUtc,endUtc:partitions[1].endUtc}],partitions,receipts,metricSpecs};
 let n=0;const ok=(v)=>{if(!v)throw Error("assertion "+n);n++};
 const result=aggregateDay(input);
 ok(result.status==="complete");ok(result.metrics[0].value===4);ok(result.metrics[1].value===6.5);ok(result.metrics[2].value===1);ok(result.incidents.length===1&&result.incidents[0].severity==="high");
 ok(aggregateDay({...input,receipts:receipts.slice(0,1)}).metrics.every(m=>m.status==="unknown"&&m.value===null));
 const throws=mut=>{let failed=false;try{aggregateDay(mut(JSON.parse(JSON.stringify(input))))}catch{failed=true}ok(failed)};
 throws(x=>{x.receipts[0].tenantId="other";return x});
 throws(x=>{x.receipts[0].businessDate="2026-12-01";return x});
 throws(x=>{x.partitions[0].endUtc="2026-11-30T23:45:00Z";return x});
 throws(x=>{x.receipts.push(x.receipts[0]);return x});
 return n;
}
console.log(`PASS ${testDay(aggregateDay)} WL-36 day assertions`);
