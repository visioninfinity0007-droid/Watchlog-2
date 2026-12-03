import test from "node:test";
import assert from "node:assert/strict";
import {ticketLinkFromSearch,ticketLoginPath,ticketAfterLogin,ticketMatchesId} from "../lib/ticket-link.mjs";
const site="22222222-2222-4222-8222-222222222222";
const link="?site="+site+"&ticket=123";
const login="/login/?return_ticket_site="+site+"&return_ticket_id=123";
test("notification link round trips through sign-in",()=>{
 assert.deepEqual(ticketLinkFromSearch(link),{site,ticket:"123"});
 assert.equal(ticketLoginPath(link),login);
 assert.equal(ticketAfterLogin(login.split("?")[1]),"/admin/tickets/"+link);
});
test("ordinary login and incomplete destinations keep existing defaults",()=>{
 for(const q of ["", "?site="+site, "?ticket=123", "?next=https://evil.invalid", "?return_ticket_site="+site]){
  assert.equal(ticketLoginPath(q),"/login/");
  assert.equal(ticketAfterLogin(q),"/");
 }
});
test("malformed, duplicate and overflowing identifiers fail closed",()=>{
 for(const id of ["0","-1","001","1e3","1.5","9223372036854775808","%2F%2Fevil.invalid","123&ticket=124","123&site="+site]){
  assert.equal(ticketLinkFromSearch("?site="+site+"&ticket="+id),null);
 }
 for(const q of ["?return_ticket_site=//evil.invalid&return_ticket_id=123","?return_ticket_site="+site+"&return_ticket_id=123&return_ticket_id=124","?return_ticket_site="+site+"&return_ticket_site="+site+"&return_ticket_id=123","?return_ticket_site="+site+"&return_ticket_id=9223372036854775808"]){
  assert.equal(ticketAfterLogin(q),"/");
 }
});
test("only a fixed internal route can be returned",()=>{
 const q="?return_ticket_site="+site.toUpperCase()+"&return_ticket_id=9223372036854775807&next=//evil.invalid";
 assert.equal(ticketAfterLogin(q),"/admin/tickets/?site="+site+"&ticket=9223372036854775807");
});
test("unsafe numeric ticket IDs never match a requested ticket",()=>{
 assert.equal(ticketMatchesId(123,"123"),true);
 assert.equal(ticketMatchesId("9223372036854775807","9223372036854775807"),true);
 assert.equal(ticketMatchesId(9007199254740992,"9007199254740992"),false);
 assert.equal(ticketMatchesId("123","124"),false);
 assert.equal(ticketMatchesId(null,"123"),false);
});
