"use client";
import {OwnerPage,Section} from "./owner/ui";
import {useEffect,useState} from "react";
import {requireTenant} from "./shell";
import {factoryLink} from "./factory-route.mjs";
export default function Locked({title,benefit}){
 const [link,set]=useState("");
 useEffect(()=>{requireTenant().then(r=>{
 if(!r?.session){location.replace("/login/");return}
 const q=new URLSearchParams(location.search);
 set(q.getAll("site").length===1?factoryLink("/home/",q.get("site"),location.pathname,q):"/home/");
 }).catch(()=>location.replace("/login/"))},[]);
 if(!link)return <p role="status">Checking access…</p>;
 return <OwnerPage siteId={new URL(link,location.origin).searchParams.get("site")} title={title}><Section title="🔒 Coming soon"><p>{benefit}</p><p>This service is not available for setup or purchase yet.</p><a href={link}>Back to overview</a></Section></OwnerPage>
}
