"use client";

import {useEffect} from "react";

export default function ExecutiveRedirect(){
  useEffect(()=>{
    const input=new URLSearchParams(location.search);
    const days=Number(input.get("days")||7);
    const sites=input.getAll("site");
    const output=new URLSearchParams();
    output.set("view",days>=30?"monthly":days>=7?"week":"daily");
    for(const site of sites)output.append("site",site);
    for(const shift of input.getAll("shift"))output.append("shift",shift);
    for(const date of input.getAll(input.has("date")?"date":"returnDate"))output.append("returnDate",date);
    location.replace("/reports/?"+output.toString());
  },[]);
  return <div className="center"><p className="muted">Opening Reports…</p></div>;
}
