# Harness Compliance Audit: Premier Code / Main site (2026-10-26)

Internal only. Checked against the `skills/tenant-intelligence-setup.md` completion gate and the factory
site type, using the WatchLog database read-only. No images were viewed.

The site has been live since 22 Oct 2026 (trial plan, 1 member, agent 5.1.4, 2,758 events
22-26 Oct) but had no harness folder and no registry entry, so the customer AI had no governed
context for it. This record creates the folder in **setup-in-progress** state. It is deliberately
not listed as an active tenant, so it is not compiled into the runtime AI until the gate below passes.

| Gate / rule | Status | Evidence |
|---|---|---|
| Site type identified, reusable policy exists | ✅ | Camera names (assembly/packing lines, testing lab, IQC, ESD/battery stores) match `site-types/factory.yaml` |
| Git and DB agree on site type, hours, days, report profile | ❌ | No `site_business_context` row; hours, days and report profile unknown |
| Yesterday resolves to the latest completed business day | ❌ | Needs configured working days |
| Reporting tree + visual method exist | ✅ | `reporting/` created from the template |
| Canonical physical cameras only | ✅ | 32 configured channels on the first recorder mapped by configured name; 32 unconfigured channels on the second recorder excluded |
| Mapping confirmed before role conclusions | ⚠️ | Names are configuration only, not visually verified (`camera_identity.mapping_status`) |
| Sensitive areas excluded | ✅ | Lockers and masjid listed in `sensitive_areas_never_analyse` |
| Portal uses the four windows for the tenant type | ❌ | No factory report profile exists yet |
| Customer AI carries the tenant contract | ❌ | Intentionally not compiled until hours and profile exist |
| Daily report archive populated | ❌ | Not possible until hours are configured |
| Report recipients | ❌ | None configured for any site (checked 2026-10-26) |

## Needed from the tenant / operator

1. Working hours, working days and shift pattern (and whether any line runs overnight).
2. Owner priorities (for example: restricted-store access, line activity, after-hours presence).
3. Whether the second recorder's channels should ever be monitored (sensitive areas stay excluded).
4. Agreed periodic still cadence and retention: about 100 MB of stills per hour arrived on 26 Oct.

## Then

Add `site_business_context`, define a factory report profile, run the visual setup pass, move the row
in `tenants/README.md` to the active table and recompile with
`python prototype/scripts/compile_harness_brief.py`.
