<?php

if (!function_exists('node_bridge_api')) {
	return include QA_INCLUDE_DIR . 'qa-page-not-found.php';
}

require_once QA_INCLUDE_DIR . 'app/admin.php';
require_once QA_INCLUDE_DIR . 'app/api-usage.php';
header('Cache-Control: private, no-store');

if (!qa_admin_check_privileges($qa_content))
	return $qa_content;

$qa_content = qa_content_prepare();
$qa_content['title'] = qa_lang_html('api-usage/title');
if (qa_get_logged_in_flags() & QA_USER_FLAGS_USER_BLOCKED) {
	$qa_content['error'] = qa_lang_html('admin/no_privileges');
	return $qa_content;
}
$qa_content['navigation']['sub'] = qa_admin_sub_navigation();
$qa_content['custom'] = '<section class="qa-api-usage" data-api-usage="admin"' . qa_api_usage_status_attributes('admin/api-usage') . '>
	<p role="status">' . qa_lang_html('api-usage/loading') . '</p>
	<div data-tables hidden>';
foreach (array('endpoints' => array('method', 'endpoint'), 'users' => array('user', 'email')) as $table => $columns) {
	$qa_content['custom'] .= '<div class="qa-api-usage-table"><table>
		<caption>' . qa_lang_html('api-usage/' . $table) . '</caption><thead><tr>';
	foreach (array_merge($columns, array('total')) as $column) {
		$qa_content['custom'] .= '<th scope="col">' . qa_lang_html('api-usage/' . $column) . '</th>';
	}
	$qa_content['custom'] .= '</tr></thead><tbody data-rows="' . $table . '"></tbody></table></div><p data-empty="' . $table . '" hidden>' .
		qa_lang_html('api-usage/no_' . $table) . '</p>';
}
$qa_content['custom'] .= '<button type="button" data-more hidden>' . qa_lang_html('api-usage/more_users') . '</button></div></section>';

return $qa_content;
