"use client";
import AddSite from "./add-site";
import BusinessCalendar from "./business-calendar";
import AccountContactSharing from "./account-contact-sharing";
import SiteList from "./site-list";
import SiteQuotes from "../owner/site-quotes";
import PosSource from "./pos-source";
import AssociationPilot from "./association-pilot";
import WarehouseRecordDay from "./warehouse-record-day";
import useCustomerSettings from "./use-customer-settings";
import {OwnerPage,Section,Row,Notice,Loading} from "../owner/ui";

export default function CustomerSettingsV2(){
  const s=useCustomerSettings();
  const billingHref=s.siteId?"/settings/account/?site="+encodeURIComponent(s.siteId):"/settings/account/";
  const loading=!s.sitesLoaded&&!s.error;
  return <OwnerPage active="Settings" email={s.email} siteId={s.siteId}
    kicker={["Account",s.current?.name]}
    title="Account and sites"
    actions={<a className="ow-btn quiet" href={billingHref}>Billing & account</a>}>
    {s.error&&<Notice tone="bad">{s.error} <button className="ow-btn quiet small" type="button" onClick={()=>location.reload()}>Retry account</button></Notice>}
    {loading?<Loading label="Loading account and sites"/>:!s.sitesLoaded?null:<>
      <Section first title="Sites" count={s.sites.length||null} note="Choose a site to manage its settings. Guided Setup connects a new site's cameras.">
        <AddSite role={s.role} sites={s.sites}/>
        <SiteList key={s.siteId} settings={s}/>
      </Section>

      <BusinessCalendar key={s.siteId} siteId={s.siteId}/>
      {s.siteId&&["owner","admin"].includes(s.role)&&<SiteQuotes key={"quotes:"+s.siteId} siteId={s.siteId} siteName={s.current?.name} role={s.role}/>}
      {s.siteId&&["owner","admin"].includes(s.role)&&<PosSource key={"pos:"+s.siteId} siteId={s.siteId} role={s.role}/>}
      {s.sitesLoaded&&s.current?.id===s.siteId&&s.siteId&&["owner","admin"].includes(s.role)&&<AssociationPilot key={"association:"+s.siteId+":"+s.role} siteId={s.siteId} role={s.role}/>}
      {s.siteId&&["owner","admin"].includes(s.role)&&<WarehouseRecordDay key={"warehouse-records:"+s.siteId} siteId={s.siteId}/>}
      <AccountContactSharing key={"contact:"+s.siteId} siteId={s.siteId} role={s.role}/>
      <Section title="Account and team" note="Team access and billing apply to the entire account. The business profile belongs to the selected site.">
        <div className="ow-rows">
          {s.siteId&&<Row compact tone="neutral" title="Business profile" body="Confirm industry, hours and management priorities for the selected site." action={<a href={"/business-profile/?site="+encodeURIComponent(s.siteId||"")}>Open profile</a>}/>}
          <Row compact tone="neutral" title="Team" body="People with access, their roles and pending invitations." action={<a href="/team/">Manage team</a>}/>
          <Row compact tone="neutral" title="Plan, billing and agreements" body="Current plan, account status, payments and documents." action={<a href={billingHref}>Open</a>}/>
          <Row compact tone="neutral" title="Your sign-in" body={s.email||"Signed in"} meta={[s.role?"Role: "+s.role.replace(/^./,c=>c.toUpperCase()):null]}/>
        </div>
      </Section>
    </>}
  </OwnerPage>;
}
