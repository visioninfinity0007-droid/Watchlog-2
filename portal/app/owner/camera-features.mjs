// A missing or foreign-site response never implies entitlement.
export function scopedFeatures(payload, siteId) {
  if (!siteId || payload?.site_id !== siteId || typeof payload.managed !== "boolean" || !Array.isArray(payload.features)) return null;
  return payload;
}
export function featureAvailability(payload,siteId,cameraId,key,at=Date.now()) {
  const scope=scopedFeatures(payload,siteId);
  if (!scope || !cameraId || !key) return "unknown";
  if (!scope.managed) return "legacy";
  const grant=scope.features.find(f=>f.camera_id===cameraId && f.feature_key===key);
  if (!grant) return "not-included";
  if (grant.enabled!==true) return "disabled";
  const start=Date.parse(grant.starts_at),end=grant.ends_at==null?Infinity:Date.parse(grant.ends_at);
  if (!Number.isFinite(start)||Number.isNaN(end)||end<=start) return "unknown";
  if (at<start) return "scheduled";
  if (at>=end) return "expired";
  return grant.effective===true?"included":"unknown";
}
export function featureCanActivate(state){return state==="included"||state==="legacy";}
export const featureLabels={unknown:"Availability unconfirmed",legacy:"Existing service",included:"Included in service",
  "not-included":"Not included",disabled:"Disabled",scheduled:"Not yet available",expired:"Service expired"};
