"use client";

const KEY_ID="watchlog:selected-site-id";
const KEY_NAME="watchlog:selected-site-name";

export function selectedSiteId(){
  if(typeof window==="undefined")return "";
  const params=new URLSearchParams(window.location.search);
  if(params.has("site"))return params.getAll("site").length===1?params.get("site"):"";
  try{return window.localStorage.getItem(KEY_ID)||""}catch{return ""}
}

export function selectedSiteName(){
  if(typeof window==="undefined")return "";
  try{return window.localStorage.getItem(KEY_NAME)||""}catch{return ""}
}

export function rememberSite(id,name=""){
  if(typeof window==="undefined"||!id)return;
  try{window.localStorage.setItem(KEY_ID,String(id));
  if(name)window.localStorage.setItem(KEY_NAME,String(name));else window.localStorage.removeItem(KEY_NAME)}catch{}
}

export function clearRememberedSite(){
  if(typeof window==="undefined")return;
  try{window.localStorage.removeItem(KEY_ID);
  window.localStorage.removeItem(KEY_NAME)}catch{}
}

export function withSite(href,id=selectedSiteId()){
  if(!id||!href||href.startsWith("http"))return href;
  const [path,hash=""]=href.split("#");
  if(new URLSearchParams(path.split("?")[1]||"").has("site"))return href;
  const join=path.includes("?")?"&":"?";
  return `${path}${join}site=${encodeURIComponent(id)}${hash?`#${hash}`:""}`;
}

export function siteDestination(route,id,search){
  const [path,query=""]=route.split("?");
  const q=new URLSearchParams(query),old=new URLSearchParams(search);
  // Preserve only view parameters, never a camera, record or draft.
  for(const key of ["view","tab","date","days","filter"]){
    const value=old.get(key);
    if(value&&/^[a-z0-9_-]{1,40}$/i.test(value))q.set(key,value);
  }
  q.set("site",id);
  return path+"?"+q.toString();
}
