try{
for(const width of [1366,390]){
 const page=await browser.newPage({viewport:{width,height:860}});
 await page.clock.setFixedTime(new Date(now));
 page.setDefaultTimeout(4500);
 const errors=[];
 page.on("pageerror",e=>errors.push(e.message));
 const recorders=Array.from({length:5},(_,i)=>({id:"r"+i,name:"Recorder "+i,state:"healthy",camera_ids:[],cameras:Array.from({length:16},(_,j)=>({id:"view-"+i+"-"+j,name:(i?"Gate ":"Loading ")+j,channel:j+1,physical:j+1,monitor:!i,monitored:!i,recorder_id:"r"+i,excluded:false,signal_status:i?"not_monitored":"working"}))}));
 const overrides={...factoryFixture,wl_my_role:"owner",wl_ai_context:{...factoryFixture.wl_ai_context,site:{id:SITE_ID},cameras:recorders.flatMap(x=>x.cameras)},wl_my_site_recorders:{site_id:SITE_ID,recorders},wl_recorder_board:{as_of:new Date(now).toISOString(),sites:[{tenant_id:"t",site_id:SITE_ID,site:"Factory",recorders,unassigned:0}]}};
 await installFixture(page,overrides,{mode:"commercial",calls:0});
 await page.route("**/rpc/wl_module_activity*",async route=>{
 const a=route.request().postDataJSON();
 const hour=a.p_date+"T09:00:00+05:00";
 await route.fulfill({json:{site:SITE_ID,module:a.p_module,date:a.p_date,timezone:sites[0].timezone,configured:true,periods:[{camera_id:"view-0-0",area:a.p_module==="vehicles"?"entry":"loading",hour,first_seen:hour,last_seen:hour,incident:"321"}]}});
 });
 const plans={};
 await page.route("**/rpc/wl_module_plan*",async route=>{
 const a=route.request().postDataJSON(),key=a.p_module;
 if(a.p_site!==SITE_ID)throw Error("scope");
 if(a.p_choices)plans[key]=a.p_choices;
 await route.fulfill({json:{site:SITE_ID,module:key,choices:plans[key]||[],revision:plans[key]?1:0,state:"coming",subscribed:false}});
 });
 for(const [path,ready] of [["control-room/","All cameras · 80"],["factory/?area=dispatch","Choose cameras and areas"],["factory/?area=vehicles","Choose cameras and areas"],["factory/?area=production","Coming soon"],["factory/?area=warehouse","Coming soon"],["people/","Coming soon"],["home/","Plan camera coverage"]]){
 try{
 await page.goto(BASE+"/"+path+(path.includes("?")?"&":"?")+"site="+SITE_ID);
 await page.getByText(ready,{exact:false}).first().waitFor();
 if(path==="control-room/"){
 const inv=page.getByRole("region",{name:"Camera inventory"});
 await inv.getByText("Next",{exact:true}).click();await inv.getByText("13–24 of 80").waitFor();
 await inv.locator("select").first().selectOption("r3");
 await inv.locator("input").fill("Gate 14");
 await inv.getByText("1–1 of 1").waitFor();
 }
 if(ready.startsWith("Choose")){
 await page.getByText("Choose from 80 views").click();
 await page.locator("main details label select").first().selectOption({index:1});
 await page.getByText("Save plan",{exact:true}).click();
 await page.getByText("Camera plan saved.",{exact:false}).waitFor();
 await page.reload();await page.getByText("Remove",{exact:true}).first().waitFor();
 const evidence=page.getByText("Review incident",{exact:true});await evidence.waitFor();
 if(!new URL(await evidence.getAttribute("href"),BASE).searchParams.has("site"))throw Error("lost scope");
 }
 if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))throw Error("overflow");
 console.log(width,path,"pass");
 }catch(e){console.log(width,path,"FAIL",e.message.slice(0,100), (await page.locator("body").innerText()).slice(-320).replaceAll("\n"," "));process.exitCode=1}
 }
 if(errors.length){console.log(errors);process.exitCode=1}
 await page.close();
}
}finally{await browser.close()}
