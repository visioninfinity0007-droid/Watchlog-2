import test from "node:test";
import assert from "node:assert/strict";
import calc from "../../deploy/wordpress/themes/watchlog/pricing-scenario.js";
const base={sites:"2",cameras:"8",rate:"1230",extra:"500.25"};
test("hypothetical camera and feature budgets use exact minor units",()=>assert.deepEqual(calc.calculate(base),{sites:2,cameras:16,cameraMinor:1968000,featureMinor:100050,totalMinor:2068050}));
test("single site, fractional rate and zero allowance",()=>assert.equal(calc.calculate({sites:"1",cameras:"3",rate:"0.11",extra:"0"}).totalMinor,33));
test("no defaults for unapproved rate and invalid values fail closed",()=>{for(const [k,v] of [["sites","0"],["sites","1001"],["cameras","301"],["cameras","1.5"],["rate",""],["rate","0"],["rate","-1"],["rate","1e3"],["rate","1.001"],["extra","NaN"],["extra",null]])assert.equal(calc.calculate({...base,[k]:v}),null);});
