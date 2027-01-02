"use client";
import {useEffect,useState} from "react";
import CustomerPeople from "./customer-workspace";
import VisitRegister from "./visit-register";
import Locked from "../locked";
export default function Page(){return <Locked title="Workforce" benefit="Review staff attendance and visitor activity against site records."/>}
function PreviousPeoplePage(){
 const [mode,setMode]=useState(null);
 useEffect(()=>{const tab=new URLSearchParams(location.search).get("tab");setMode(["people","today","productivity","checks"].includes(tab)?"observations":"daily");},[]);
 return mode==="observations"?<CustomerPeople/>:mode==="daily"?<VisitRegister/>:<p role="status">Loading People…</p>;
}
