<?php

header('Cache-Control: private, no-store');

function qa_ajax_api_usage()
{
	if (!function_exists('node_bridge_api') || !qa_is_http_post())
		return array('error' => array('code' => 'unavailable'));

	if (!qa_is_logged_in())
		return array('error' => array('code' => 'signIn'));

	$view = qa_post_text('view');
	$admin = $view === 'admin';
	if ($view !== 'summary' && !$admin)
		return array('error' => array('code' => 'unavailable'));

	if ($admin && (qa_get_logged_in_level() < QA_USER_LEVEL_ADMIN || (qa_get_logged_in_flags() & QA_USER_FLAGS_USER_BLOCKED)))
		return array('error' => array('code' => 'forbidden'));

	if (!qa_check_form_security_code($admin ? 'admin/api-usage' : 'api-usage', qa_post_text('code')))
		return array('error' => array('code' => 'expired'));

	$after = qa_post_text('after');
	$paths = $admin
		? array('/api/v1/admin/usage/users' . ($after === null ? '' : '?after=' . rawurlencode($after)))
		: array('/api/v1/usage');
	if ($admin && $after === null)
		$paths[] = '/api/v1/admin/usage/endpoints';

	$data = array();
	foreach ($paths as $path) {
		$result = node_bridge_api('GET', $path);
		if ($result['status'] !== 200 || !is_array($result['data'])) {
			$code = $result['status'] === 401 ? 'signIn' : ($result['status'] === 403 ? 'forbidden' : 'unavailable');
			return array('error' => array('code' => $code));
		}
		$data = array_merge($data, $result['data']);
	}
	return $data;
}

echo "QA_AJAX_RESPONSE\n" . json_encode(qa_ajax_api_usage(), JSON_INVALID_UTF8_SUBSTITUTE);
