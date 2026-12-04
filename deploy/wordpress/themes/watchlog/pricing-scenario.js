/* Non-binding planning calculator. No checkout, network request, storage or pricing mutation. */
(function(){
 'use strict';
 function integer(v,max){return typeof v==='string'&&/^\d+$/.test(v)&&Number.isSafeInteger(Number(v))&&Number(v)<=max?Number(v):null;}
 function money(v){if(typeof v!=='string'||!/^\d{1,7}(?:\.\d{1,2})?$/.test(v))return null;var parts=v.split('.');return Number(parts[0])*100+Number((parts[1]||'').padEnd(2,'0'));}
 function calculate(input){
  var sites=integer(input.sites,1000),cameras=integer(input.cameras,300),rate=money(input.rate),extra=money(input.extra);
  if(sites===null||sites===0||cameras===null||cameras===0||rate===null||rate===0||extra===null)return null;
  var totalCameras=sites*cameras,subtotal=totalCameras*rate,features=sites*extra,total=subtotal+features;
  return Number.isSafeInteger(total)?{sites:sites,cameras:totalCameras,cameraMinor:subtotal,featureMinor:features,totalMinor:total}:null;
 }
 if(typeof module==='object'&&module.exports){module.exports={calculate:calculate};return;}
 var form=document.getElementById('wl-pricing-scenario');if(!form)return;
 var result=form.querySelector('[data-estimate]');
 function update(){var fields=form.elements;var r=calculate({sites:fields.sites.value,cameras:fields.cameras.value,rate:fields.rate.value,extra:fields.extra.value});
  if(!r){result.textContent='Enter valid scenario inputs to calculate a planning estimate.';return;}
  var fmt=function(v){return new Intl.NumberFormat('en-PK',{style:'currency',currency:'PKR',minimumFractionDigits:2}).format(v/100);};
  result.textContent=r.cameras.toLocaleString('en-PK')+' cameras across '+r.sites+' sites: '+fmt(r.cameraMinor)+' camera allowance + '+fmt(r.featureMinor)+' feature allowance = '+fmt(r.totalMinor)+' / month (illustrative, not a quote).';
 }
 form.addEventListener('input',update);form.addEventListener('submit',function(e){e.preventDefault();update();});update();
})();
