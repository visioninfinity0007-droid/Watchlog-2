# Method: Recognising People (staff profiles and faces)

**Customer status:** Face recognition is a WatchLog feature, live for sites that turned on the People
module (Al-Khalid since 6 Nov 2026).

**Status: LIVE per site.** A site can show recognised names once the conditions below are met for it.
Face, "recognised" and "facial recognition" wording is wanted on owner pages.

Internal method. Customer wording is in the last section.

## History

- 28 Sep 2026: 0 usable faces in 13 stills (faces 7-46 px, cameras high and low resolution).
- 6-7 Nov 2026: People module live (0211): YuNet + SFace on the WatchLog server, full-resolution
  views, minimum face 40 px. Follow-the-visit (0218) names small faces that continue a named stay.
- 11 Nov 2026 (owner decision): same-day follow-on across cameras by person box and look (person
  re-identification), anchored on a face recognition (see Procedure step 4). Target 90% correct names, measured, never assumed.

## Conditions before recognition may go live (all required)

1. **Consent and scope.**
   - Written client consent.
   - Only people who agreed to be enrolled, normally staff.
   - Never customers or the public.
   - Each profile can be withdrawn and deleted on request.
2. **Full-resolution capture.** The Dahua full-resolution still fix must be live on the site agent.
3. **A face-height camera** where people naturally face it: entrance, till or reception, with
   adequate light.
4. **Profiles live only in the WatchLog database** with retention and access control.
   - Never in Git, the harness, chat history or reports.
   - Face data is biometric: store and process it only under the site's egress policy.
5. **Validation.** Measured match accuracy on the site's own camera against a human-checked sample,
   before any claim is shown to a customer.

## Procedure once live

1. Enrol 3-5 consented reference photos per person; store only the face data needed for matching.
2. Match only faces large and sharp enough to pass the quality gate. Below it, the result is
   "unidentified", never a guess.
3. Report a match with its certainty in plain words. An unmatched face is "an unidentified person".
4. Same-day follow-on (owner decision, 11 Nov 2026). A person whose face is not clear enough may be
   named only when ALL of these hold:
   - the same enrolled, consented person was recognised by face at the same site on the same day;
   - their person box on another view looks like them (person re-identification model) clearly more
     than like anyone else recognised that day, and more than like anyone seen while they were known
     to be somewhere else at that moment (one place at a time: this keeps uniformed guards unnamed);
   - the name is saved with basis "body", linked to the face recognition it came from, and shown in
     Check names so the owner can confirm or reject it.
   Clothing colour alone is NOT enough: on 10 Nov it named Haris as another member of staff.
   Never name visitors or anyone not enrolled this way, never carry a look to another day, and
   never name from role, location or timing alone. Report accuracy from owner checks.
5. Attendance or time-on-site claims require an enrolled person plus a face-height camera at the
   entry point, and they still carry coverage caveats.

## Customer-facing claims

- For consented enrolled staff: "Recognised as [enrolled name] at the entrance at 9:02 AM."
- A name given without a clear face says so: "[name], no clear face; looks like when recognised by face
  at 7:25 pm". It can be confirmed or rejected in Check names.
- Anyone else is "a visitor" or "an unidentified person". Never recognise or name customers or visitors.
