import assert from "node:assert/strict";
import {industryMetrics} from "../../portal/app/owner/industry-measurements.mjs";
const roles={office:"reception",school:"school_gate",restaurant:"dining",retail:"sales_floor",factory:"production_zone",warehouse:"receiving",dark_store:"packing",security_company:"guard_post",site_association:"common_area",general:"entrance"};
for(const [industry,purpose] of Object.entries(roles)){
 const data={hour_slots:[{key:"a"},{key:"b"}],rooms:[{room:"One",purpose,hours:{a:{max:0},b:{max:3},outside:{max:999}}},{room:"Two",purpose,hours:{a:{max:4},b:{max:2}}},{room:"Invalid",purpose,hours:{a:{max:-1},b:{max:2.5}}},{room:"Wrong purpose",purpose:"not_configured",hours:{a:{max:999}}}]};
 const metrics=industryMetrics(industry,data);
 assert.equal(metrics[0].value,4,industry);
 assert.equal(metrics[1].value,null,industry+" unknown");
 assert.equal(metrics[2].value,null,industry+" unknown");
 assert.equal(industryMetrics(industry,{hour_slots:[{key:"a"}],rooms:[{room:"Zero",purpose,hours:{a:{max:0}}}]})[0].value,0,industry+" zero");
 assert.equal(industryMetrics(industry,{hour_slots:[],rooms:data.rooms})[0].value,null,industry+" no completed slots");
 console.log("PASS "+industry+" scoped peak, overlap, unknown and confirmed zero");
}
