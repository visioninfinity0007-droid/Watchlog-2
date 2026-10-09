import test from 'node:test';
import assert from 'node:assert/strict';
import {restaurantDayFacts,periodFactEligible} from '../portal/app/home/restaurant-fact-contract.mjs';
test('manual reviewed peak remains a quote, not a computed customer total',()=>{
 const r=restaurantDayFacts({serviceDate:'2026-10-01',report:{revision:4,payload:{metrics:[{label:'Peak visible diners',value:'~26–30',note:'Approximate simultaneous visible diners'}]}}});
 assert.equal(r.facts.peak_visible_diners_approx.status,'saved_report_estimate');
 assert.equal(r.facts.peak_visible_diners_approx.value,'~26–30');
 assert.equal(r.facts.peak_visible_diners_approx.eligible_as_site_total,false);
 assert.equal(r.facts.direct_reconstructed_covers.status,'unavailable');
 assert.equal(periodFactEligible([r],'peak_visible_diners_approx'),false);
});
test('one timing sample cannot become an average',()=>{
 const x=restaurantDayFacts({structured:{reconciliation:{ready:true},metrics:{median_time_to_first_service_minutes:10,first_service_sample_sessions:1}}});
 assert.equal(x.facts.median_first_visible_service.status,'unavailable');
 assert.equal(x.facts.median_first_visible_service.sample_size,1);
});
test('eligible sample and physical table reconciliation allow computed timing',()=>{
 const x=restaurantDayFacts({structured:{reconciliation:{ready:true},metrics:{median_time_to_first_service_minutes:10,first_service_sample_sessions:7}}});
 assert.equal(x.facts.median_first_visible_service.status,'computed_eligible');
 assert.equal(x.facts.median_first_visible_service.sample_size,7);
 assert.equal(periodFactEligible([x],'median_first_visible_service'),true);
});
test('period metric eligibility refuses a mixture of manual and computed facts',()=>{
 const a=restaurantDayFacts({report:{payload:{metrics:[{label:'Peak visible diners',value:'18-22'}]}}});
 const b=restaurantDayFacts({structured:{reconciliation:{ready:true},metrics:{median_time_to_first_service_minutes:9,first_service_sample_sessions:6}}});
 assert.equal(periodFactEligible([a,b],'median_first_visible_service'),false);
});