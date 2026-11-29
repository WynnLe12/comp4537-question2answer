<?php

if (QA_FINAL_EXTERNAL_USERS || !function_exists('node_bridge_api')) {
	return include QA_INCLUDE_DIR . 'qa-page-not-found.php';
}

header('Cache-Control: private, no-store');
if (!qa_is_logged_in()) {
	qa_redirect('login', array('to' => qa_path('api-usage', null, '')));
}

require_once QA_INCLUDE_DIR . 'app/api-usage.php';
$qa_content = qa_content_prepare();
$qa_content['title'] = qa_lang_html('api-usage/my_title');
$qa_content['navigation']['sub'] = qa_user_sub_navigation(qa_get_logged_in_handle(), 'api-usage', true);
$qa_content['custom'] = qa_api_usage_summary_panel(false);

return $qa_content;
