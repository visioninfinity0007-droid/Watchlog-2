# WL-33 dependency provenance and release acceptance

## Source inventory (3 December 2026)

Run `python tools/release_dependency_inventory.py --revision <exact-commit> --out <qa-path>/source-inventory.json` from this repository. The command reads committed blobs only, does not resolve or install dependencies, and records SHA-256 and size of each source input. The JSON is a source inventory, not a software bill of materials for built artifacts or a legal clearance.

At combined release 16d6a33c, the inventory covered 23 inputs: 11 Dockerfiles (13 FROM references, including stages), two npm locks (230 declared package entries, all with declared license metadata), nine Python requirements/input/lock files (70 entries, no unparsed entries), and the tracked YOLO model. Four checksum-declared model downloads were recorded; their actual downloaded bytes and licensing terms were not verified. Package entries across manifests are not unique packages. Python requirements include ranges and build dependencies; their installed transitive resolution and licenses remain unverified. The existing Windows build manifest captures actual bundle hashes and must be generated on a clean authorized artifact build separately.

Manual tests: four new inventory tests and four existing CI registration tests passed. An initial fixture encoding issue was corrected and the repeat passed. No runtime or schema changes. No legal sign-off, model redistribution approval, container SBOM, frozen executable inventory, or deployment is claimed.

## Release gates still open

- Generate SBOMs from actual built Windows artifacts and production container images; reconcile with the source inventory and artifact hashes.
- Retain exact license texts, attribution and notices for shipped packages and binary components; check FFmpeg build configuration and Qt distribution obligations.
- Verify exact model-weight terms and redistribution permissions, not just repository comments or runtime-library licenses. Review hosted service contracts and privacy constraints separately.
- Record authorized legal/commercial decision before distributing any unapproved artifact or enabling new processing.
