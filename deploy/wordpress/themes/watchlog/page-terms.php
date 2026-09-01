<?php
/* Terms version 2026-09-01. WatchLog reports; it does not guard. */
if (!defined('ABSPATH')) { exit; }
get_header();
?>
<section class="page-hero dark field">
  <div class="wrap" style="max-width:50rem">
    <nav class="crumbs" aria-label="Breadcrumb"><a href="<?php echo esc_url(home_url('/')); ?>">Home</a><span class="sep">/</span><span>Terms</span></nav>
    <span class="eyebrow">Terms | Version 2026-09-01</span>
    <h1>The commitments on both sides, in plain terms.</h1>
    <p class="lead measure">WatchLog is a reporting and CCTV intelligence service. It works alongside your security and operations teams. It does not replace guarding, live monitoring or physical response.</p>
  </div>
</section>

<section class="light">
  <div class="wrap">
    <div class="prose">
      <h2>What WatchLog does</h2>
      <p>WatchLog connects to a supported recorder through the site PC, processes supported camera events locally, keeps validated event data and incident stills in the tenant account, provides configured analytics and generates daily reports.</p>

      <h2>What it does not do</h2>
      <p>WatchLog does not prevent incidents, does not replace a live control room, does not dispatch a response, and is not a substitute for guards, alarms, emergency services or insurance. It gives authorized teams better visibility into existing CCTV.</p>

      <h2>Local recorder and data boundary</h2>
      <p>The recorder is not exposed to the public internet by WatchLog. Recorded video remains on the recorder. WatchLog sends validated event metadata and the incident stills required by enabled product features to the tenant account. Recorder credentials remain on the site PC.</p>

      <h2>Availability</h2>
      <p>WatchLog depends on the site PC, recorder, camera system, local network and internet connection. When a dependency is unavailable, reporting or data delivery may be delayed. The portal surfaces site and camera health so an operator can see when a site needs attention.</p>

      <h2>Your responsibilities</h2>
      <ul>
        <li>Keep the supported site PC switched on and connected.</li>
        <li>Maintain lawful authority to operate the cameras and process the images they capture.</li>
        <li>Protect account credentials and grant portal access only to authorized people.</li>
        <li>Keep company, billing and report-recipient details accurate.</li>
      </ul>

      <h2>Plans, trial and billing</h2>
      <p>Standard plans are billed monthly per site. The trial is fourteen days and needs no card. Standard plans are month-to-month and can be cancelled for the end of the current paid period. Enterprise terms may be set in a separate order. When entitlement lapses, scheduled reporting pauses but existing account history is preserved unless the account is later closed under the applicable data-retention process.</p>

      <h2>Commercial record</h2>
      <p>When an account owner accepts a WatchLog service agreement, WatchLog records the legal customer name, selected plan, this Terms version and the acceptance time. The accepted record and its generated PDF remain available in the tenant Documents area. A later Terms version does not rewrite a previous acceptance record.</p>

      <h2>Incident still retention</h2>
      <p>Incident still retention follows the active plan: Starter 7 days, Growth 30 days, Enterprise 90 days, and trial accounts 14 days. Removing an incident still does not remove the corresponding event history or previously generated daily report document.</p>

      <h2>Account closure and export</h2>
      <p>Before closing an account, export the records you need from the portal. Account closure and deletion requests are handled under the current Privacy notice and any legal retention requirements that apply to the provider or customer.</p>
    </div>
  </div>
</section>
<?php get_footer(); ?>
