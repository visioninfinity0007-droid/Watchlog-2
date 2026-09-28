# Tenant visual evidence playbook

Adapt this file during tenant setup. The tenant-specific copy is the operational method for any AI producing reports from camera evidence.

1. Resolve the tenant's business/service window and local timezone before selecting images.
2. Inventory every available raw snapshot/evidence item in the window with ID, physical camera and local capture time.
3. Measure coverage and gaps before interpreting activity.
4. Run a cross-camera orientation pass to verify the configured physical roles still match the visible scenes.
5. Review the complete sequence camera-by-camera for a full daily audit. If sampling is used, declare the sampling plan and do not present it as full coverage.
6. Extract direct visual observations first. Do not use derived database counters as a substitute for the visual pass when the task explicitly requires visual extraction.
7. Apply only metrics allowed by the inherited site-type policy and tenant context.
8. Separate direct observations, derived estimates and unsupported metrics.
9. Assess image/geometry quality: glare, low light, blur, angle, occlusion, obstruction, blind areas and mapping confidence.
10. Aggregate only after the visual extraction is complete.
11. Require repeated evidence for trends and recommendations.
12. Write both the summary and detailed report under `reporting/daily-reports/`, preserving evidence IDs for material findings.
