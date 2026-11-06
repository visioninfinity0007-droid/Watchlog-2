// Portal audit 6 Nov 2026: customer pages showed internal camera rows ("MediaProfile_Channel3_MainStream",
// legacy stream profiles kept only for history). They are not cameras an owner has; keep them out of every
// camera list, health list and silent-camera notice on the customer pages.
const INTERNAL_NAME = /^MediaProfile_|_MainStream$|_SubStream$/i;

export function isCustomerCamera(c) {
  if (!c) return false;
  const name = String(c.name ?? c.camera ?? "");
  const channel = String(c.channel ?? c.physical_channel ?? "");
  return !INTERNAL_NAME.test(name) && !/^legacy/i.test(channel);
}

export function customerStudio(data) {
  if (!data) return data;
  return { ...data, sites: (data.sites || []).map((s) => ({ ...s, cameras: (s.cameras || []).filter(isCustomerCamera) })) };
}

export function customerHealth(data) {
  if (!data) return data;
  return { ...data, cameras: (data.cameras || []).filter(isCustomerCamera),
           faults: (data.faults || []).filter((f) => isCustomerCamera({ name: f.camera ?? f.camera_name ?? "" })) };
}

export function customerOverview(data) {
  if (!data) return data;
  const out = { ...data };
  for (const k of ["silent_cameras", "faults_24h"]) {
    if (Array.isArray(out[k])) out[k] = out[k].filter((x) => isCustomerCamera({ name: x.camera ?? "" }));
  }
  if (out.attention && typeof out.attention === "object") {
    const a = { ...out.attention };
    for (const k of ["silent_cameras", "faults_24h"]) if (Array.isArray(a[k])) a[k] = a[k].filter((x) => isCustomerCamera({ name: x.camera ?? "" }));
    out.attention = a;
  }
  if (Array.isArray(out.sites)) out.sites = out.sites.map((s) => (Array.isArray(s.cameras) ? { ...s, cameras: s.cameras.filter(isCustomerCamera) } : s));
  return out;
}
