import {chromium} from "@playwright/test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
const base=process.env.VISUAL_QA_BASE||"http://127.0.0.1:3100";
const user="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",tenant="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",first="11111111-1111-4111-8111-111111111111",second="22222222-2222-4222-8222-222222222222";
const now="2026-12-02T10:00:00Z";
const fields=["capture_attempt","capture_bytes","capture_ms_total","capture_ms_max","spooled","returned_to_collector","unavailable","recorder_unavailable","spool_paused","delegated_to_server","optional_identical_omitted","optional_capture_budget_deferred"];
const session={access_token:"eyJhbGciOiJub25lIiwidHlwIjoiSldUIn0."+Buffer.from(JSON.stringify({sub:user,role:"authenticated",aud:"authenticated",exp:4102444800})).toString("base64url")+".fixture",refresh_token:"fixture-only",expires_at:4102444800,user:{id:user,email:"qa@example.invalid",aud:"authenticated",role:"authenticated",app_metadata:{},user_metadata:{}}};
const sites=[first,second].map((site_id,i)=>({site_id,tenant_id:tenant,tenant:"Fixture customer",site:i?"Second QA":"Main QA",site_type:"office",agent_online:true,cameras:2,analytics_rules:0,report_failures_7d:0,incidents_24h:0,analytics_24h:0}));
const sample={schema:"sampling_window_v1",state:"local_only",duration_s:300,age_s:5,camera_fields:fields,camera_count:2,omitted_buckets:1,cameras:[["1",3,30000,300,100,0,3,0,0,0,0,0,0]],totals:{capture_attempt:3,returned_to_collector:3}};
const browser=await chromium.launch({headless:true,...(process.env.WL_QA_CHROME?{executablePath:process.env.WL_QA_CHROME}:{})});
try {
 await fs.mkdir("visual-qa-output",{recursive:true});
 for(const width of [1440,390]){
  const page=await browser.newPage({viewport:{width,height:900}});
  const errors=[],requests=[];
  let mismatch=false;
  page.on("pageerror",e=>errors.push(e.message));
  await page.addInitScript(session=>localStorage.setItem("sb-visual-qa-auth-token",JSON.stringify(session)),session);
  await page.route("https://**/*",async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.hostname!=="visual-qa.supabase.co")return route.abort();
   const key=url.pathname.split("/").pop();
   const p=req.postDataJSON()||{};
   let data=null;
   if(key==="wl_platform_me")data={role:"platform_support"};
   else if(key==="wl_platform_operations")data={sites};
   else if(key==="wl_platform_management_overview")data={sites:[]};
   else if(key==="user")data=session.user;
   else if(key==="wl_platform_sampling_telemetry"){
    requests.push(p);
    const id=mismatch?first:p.p_site_id;
    data={tenant_id:tenant,site_id:id,server_time:now,truncated:false,recorders:p.p_site_id===first?[
       {agent_id:first,recorder_id:first,reported_at:now,state:"local_only",sampling:sample},
       {agent_id:first,recorder_id:second,reported_at:now,state:"stale",sampling:null}
    ]:[]};
   }
   await route.fulfill({status:200,contentType:"application/json",body:JSON.stringify(data),headers:{"access-control-allow-origin":"*","access-control-allow-headers":"*"}});
  });
  await page.goto(base+"/admin/operations/");
  await page.getByRole("button",{name:"Capture diagnostics",exact:true}).first().click();
  await page.getByText("Channel 1",{exact:true}).waitFor();
  await page.getByText("Stale diagnostics", {exact:false}).waitFor();
  assert.equal(requests[0].p_site_id,first);assert.equal(requests[0].p_tenant_id,tenant);
  assert.match(await page.locator("body").innerText(),/1 additional camera buckets omitted/);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),"page overflows");
  await page.screenshot({path:path.join("visual-qa-output","sampling-"+width+".png"),fullPage:true});
  await page.getByRole("button",{name:"Capture diagnostics",exact:true}).nth(1).click();
  await page.getByText("No runtime diagnostics received for this site.").waitFor();
  assert.equal(requests.at(-1).p_site_id,second);
  mismatch=true;
  await page.getByRole("button",{name:"Refresh diagnostics"}).click();
  await page.getByText("Unexpected site response").waitFor();
  assert.equal(errors.length,0,errors.join(";"));
  console.log("PASS platform sampling browser "+width+"px: scope, stale, omitted, empty, mismatch, no overflow");
  await page.close();
 }
} finally { await browser.close(); }
