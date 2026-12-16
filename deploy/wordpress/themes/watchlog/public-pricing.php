<?php
/* Public read-only projection. No private credentials or upstream diagnostics sent to visitors. */
if (!defined('ABSPATH')) { exit; }

function watchlog_pricing_public_key($key) {
    if (preg_match('/^sb_publishable_[A-Za-z0-9_-]+$/D', $key)) { return true; }
    $parts = explode('.', $key);
    if (count($parts) !== 3 || !preg_match('/^[A-Za-z0-9_-]+$/D', $parts[1])) { return false; }
    $payload = json_decode(base64_decode(strtr($parts[1], '-_', '+/'), true), true);
    return is_array($payload) && ($payload['role'] ?? '') === 'anon';
}

function watchlog_public_pricing_response() {
    $result = ['available' => false];
    $url = rtrim(trim((string) getenv('WATCHLOG_PRICING_PUBLIC_URL')), '/');
    $key = trim((string) getenv('WATCHLOG_PRICING_PUBLIC_KEY'));
    $parts = wp_parse_url($url);
    // Explicit public HTTPS origin only. Never accept a URL or key supplied by a visitor.
    if (is_array($parts) && ($parts['scheme'] ?? '') === 'https' && !empty($parts['host'])
        && empty($parts['user']) && empty($parts['pass']) && empty($parts['query']) && empty($parts['fragment'])
        && empty($parts['path']) && watchlog_pricing_public_key($key)) {
        $headers = ['apikey' => $key, 'Content-Type' => 'application/json', 'Accept' => 'application/json'];
        if (strpos($key, 'sb_publishable_') !== 0) { $headers['Authorization'] = 'Bearer ' . $key; }
        $r = wp_safe_remote_post($url . '/rest/v1/rpc/wl_public_pricing', [
            'timeout' => 5, 'redirection' => 0, 'limit_response_size' => 16384,
            'headers' => $headers, 'body' => '{}',
        ]);
        if (!is_wp_error($r) && wp_remote_retrieve_response_code($r) === 200) {
            $d = json_decode(wp_remote_retrieve_body($r), true);
            $features = ['visitor_flow','vehicle_flow','boundary_monitoring','zone_activity','dwell','checkout_activity','after_hours','line_crossing','zone_entry','zone_exit','zone_presence','zone_absence','zone_dwell','occupancy','schedule_activity','vehicle_activity','queue_wait'];
            $valid = is_array($d) && ($d['available'] ?? false) === true && ($d['currency'] ?? '') === 'PKR'
                && is_string($d['label'] ?? null) && strlen($d['label']) <= 400 && trim($d['label']) !== ''
                && is_int($d['revision'] ?? null) && $d['revision'] > 0
                && is_int($d['base_rate_minor'] ?? null) && $d['base_rate_minor'] >= 0 && $d['base_rate_minor'] <= 100000000
                && is_array($d['feature_rates'] ?? null);
            if ($valid) {
                foreach ($d['feature_rates'] as $k => $v) {
                    if (!in_array($k, $features, true) || !is_int($v) || $v < 0 || $v > 100000000) { $valid = false; break; }
                }
            }
            if ($valid) {
                $result = ['available'=>true,'currency'=>'PKR','label'=>$d['label'],'revision'=>$d['revision'],
                    'base_rate_minor'=>$d['base_rate_minor'],'feature_rates'=>(object) $d['feature_rates']];
            }
        }
    }
    $response = new WP_REST_Response($result, 200);
    $response->header('Cache-Control', 'no-store, max-age=0, must-revalidate');
    return $response;
}
add_action('rest_api_init', function() {
    register_rest_route('watchlog/v1', '/public-pricing', [
        'methods' => 'GET', 'callback' => 'watchlog_public_pricing_response', 'permission_callback' => '__return_true',
    ]);
});
