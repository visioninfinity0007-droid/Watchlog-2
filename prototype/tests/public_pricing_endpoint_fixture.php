<?php
// Standalone contract test, no WordPress installation or network access required.
// php prototype/tests/public_pricing_endpoint_fixture.php
define('ABSPATH', '/fixture');
class WP_REST_Response { public $data; public $status; public $headers=[]; function __construct($data,$status) {$this->data=$data;$this->status=$status;} function header($k,$v){$this->headers[$k]=$v;} }
function add_action($a,$b){}
function wp_parse_url($s){return parse_url($s);}
function wp_safe_remote_post($u,$args){global $calls,$upstream;$calls[]=[$u,$args];return $upstream;}
function is_wp_error($r){return $r===false;}
function wp_remote_retrieve_response_code($r){return $r['status'];}
function wp_remote_retrieve_body($r){return $r['body'];}
require __DIR__.'/../../deploy/wordpress/themes/watchlog/public-pricing.php';
function check($v,$s){if(!$v)throw new Exception($s);echo "PASS $s\n";}
$calls=[];putenv('WATCHLOG_PRICING_PUBLIC_URL');putenv('WATCHLOG_PRICING_PUBLIC_KEY');
check(watchlog_public_pricing_response()->data===['available'=>false]&&count($calls)===0,'missing config fails closed');
putenv('WATCHLOG_PRICING_PUBLIC_URL=https://example.supabase.co');
$token=function($role){return 'a.'.rtrim(strtr(base64_encode(json_encode(['role'=>$role])),'+/','-_'),'=').'.b';};
putenv('WATCHLOG_PRICING_PUBLIC_KEY='.$token('service_role'));
check(watchlog_public_pricing_response()->data===['available'=>false]&&count($calls)===0,'privileged key rejected');
putenv('WATCHLOG_PRICING_PUBLIC_KEY='.$token('anon'));
$upstream=['status'=>200,'body'=>json_encode(['available'=>true,'currency'=>'PKR','label'=>'Public rates','revision'=>2,'base_rate_minor'=>123000,'feature_rates'=>['visitor_flow'=>25000,'vehicle_flow'=>0],'private'=>'hidden'])];
$r=watchlog_public_pricing_response();
check($r->data['available']&&$r->data['base_rate_minor']===123000&&$r->data['feature_rates']->vehicle_flow===0&&!isset($r->data['private']),'allowlisted exact rates');
check($r->headers['Cache-Control']==='no-store, max-age=0, must-revalidate'&&$calls[0][1]['redirection']===0&&$calls[0][1]['headers']['Authorization']==='Bearer '.$token('anon'),'no-cache, no redirects, anon auth');
$upstream=['status'=>200,'body'=>'{"available":false}'];check(watchlog_public_pricing_response()->data===['available'=>false],'withdrawal fails closed');
$upstream=['status'=>200,'body'=>'{"available":true,"currency":"PKR","label":"Test","revision":2,"base_rate_minor":100,"feature_rates":{"unknown":1}}'];check(watchlog_public_pricing_response()->data===['available'=>false],'unknown feature rejected');
$upstream=false;check(watchlog_public_pricing_response()->data===['available'=>false],'upstream failure fails closed');
putenv('WATCHLOG_PRICING_PUBLIC_KEY=sb_publishable_fixture');$upstream=['status'=>200,'body'=>'{"available":true,"currency":"PKR","label":"Test","revision":2,"base_rate_minor":0,"feature_rates":{}}'];$r=watchlog_public_pricing_response();check($r->data['available']===true&&json_encode($r->data['feature_rates'])==='{}'&&!isset(end($calls)[1]['headers']['Authorization']),'publishable key, empty feature object');
