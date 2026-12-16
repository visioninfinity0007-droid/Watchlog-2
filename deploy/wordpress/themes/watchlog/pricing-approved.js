/* Public approved-rate estimator; no purchase, persistence, or payment. */
(function(){
 "use strict";
 var names={visitor_flow:"Visitor flow",vehicle_flow:"Vehicle flow",boundary_monitoring:"Boundary monitoring",zone_activity:"Area activity",dwell:"Time in area",checkout_activity:"Checkout activity",after_hours:"After-hours activity",line_crossing:"Crossing a line",zone_entry:"Entering an area",zone_exit:"Leaving an area",zone_presence:"Expected activity",zone_absence:"No activity",zone_dwell:"Time spent in area",occupancy:"Occupancy",schedule_activity:"Scheduled activity",vehicle_activity:"Vehicle activity",queue_wait:"Queue / waiting"};
 function minor(n){return Number.isSafeInteger(n)&&n>=0&&n<=100000000;}
 function count(s,max){return typeof s==="string"&&/^\d+$/.test(s)&&Number.isSafeInteger(Number(s))&&Number(s)<=max?Number(s):null;}
 function validate(d){
  return !!d&&d.available===true&&d.currency==="PKR"&&typeof d.label==="string"&&d.label.trim().length>=2&&d.label.length<=100&&Number.isSafeInteger(d.revision)&&d.revision>0&&minor(d.base_rate_minor)&&d.feature_rates&&typeof d.feature_rates==="object"&&!Array.isArray(d.feature_rates)&&Object.entries(d.feature_rates).every(function(kv){return Object.hasOwn(names,kv[0])&&minor(kv[1]);});
 }
 function calculate(d,sites,cameras,features){
  if(!validate(d))return null;
  var s=count(sites,1000),c=count(cameras,300);
  if(!s||!c||!features||typeof features!=="object"||Array.isArray(features))return null;
  var base=s*c*d.base_rate_minor,extra=0,lines=[];
  for(var k of Object.keys(features)){
   if(!Object.hasOwn(d.feature_rates,k))return null;
   var n=count(features[k],s*c);
   if(n===null)return null;
   var amount=n*d.feature_rates[k];extra+=amount;lines.push({key:k,cameras:n,amountMinor:amount});
  }
  var total=base+extra;
  return Number.isSafeInteger(total)?{sites:s,cameras:s*c,baseMinor:base,featureMinor:extra,totalMinor:total,lines:lines}:null;
 }
 if(typeof module==="object"&&module.exports){module.exports={validate:validate,calculate:calculate};return;}
 var form=document.getElementById("wl-approved-pricing");if(!form)return;
 var result=form.querySelector("[data-approved-estimate]"),fields=form.querySelector("fieldset"),list=form.querySelector("[data-approved-features]"),heading=form.querySelector("[data-approved-label]"),refresh=form.querySelector("[data-approved-refresh]"),state=null,busy=false;
 var fmt=function(v){return new Intl.NumberFormat("en-PK",{style:"currency",currency:"PKR",minimumFractionDigits:2}).format(v/100);};
 function update(){
  if(!state)return;
  var selected={};list.querySelectorAll("input").forEach(function(el){selected[el.name]=el.value;});
  var r=calculate(state,form.elements.sites.value,form.elements.cameras.value,selected);
  result.textContent=r?fmt(r.totalMinor)+" / month estimated ("+r.cameras+" cameras across "+r.sites+" sites; base "+fmt(r.baseMinor)+", selected features "+fmt(r.featureMinor)+"). Not a binding quote.":"Enter valid camera counts. Each feature count must not exceed your total cameras.";
 }
 async function load(){
  if(busy)return;busy=true;refresh.disabled=true;state=null;fields.disabled=true;fields.hidden=true;list.replaceChildren();heading.textContent="";result.textContent="Checking current approved pricing...";
  try{
   var url=form.dataset.endpoint;
   if(!url)throw Error("not configured");
   var response=await fetch(url,{method:"GET",cache:"no-store",credentials:"omit",redirect:"error",signal:AbortSignal.timeout(8000)});
   if(!response.ok)throw Error("unavailable");
   var d=await response.json();
   if(!validate(d))throw Error("unavailable");
   state=d;heading.textContent=d.label+" - revision "+d.revision+". Base "+fmt(d.base_rate_minor)+" per camera / month.";
   Object.entries(d.feature_rates).forEach(function(kv){var label=document.createElement("label"),input=document.createElement("input");label.textContent=names[kv[0]]+" ("+fmt(kv[1])+" / camera / month): number of cameras ";input.name=kv[0];input.type="number";input.min="0";input.max="300000";input.step="1";input.value="0";input.style.cssText="display:block;width:100%";label.append(input);list.append(label);});
   fields.disabled=false;fields.hidden=false;update();
  }catch{result.textContent="Approved pricing is unavailable. Request a quote for your specific requirements.";}finally{busy=false;refresh.disabled=false;}
 }
 form.addEventListener("input",update);form.addEventListener("submit",function(e){e.preventDefault();update();});refresh.addEventListener("click",load);
 // Returning to the tab or refreshing explicitly checks the current publication again.
 document.addEventListener("visibilitychange",function(){if(!document.hidden)load();});load();
})();
