<?php

function qa_api_usage_status_attributes($action)
{
	$attributes = ' data-code="' . qa_html(qa_get_form_security_code($action)) . '"';
	foreach (array('loading', 'unavailable', 'sign_in', 'forbidden', 'expired') as $name) {
		$attributes .= ' data-' . str_replace('_', '-', $name) . '="' . qa_lang_html('api-usage/' . $name) . '"';
	}
	return $attributes;
}

function qa_api_usage_summary_panel($showlink = true)
{
	$html = '<section class="qa-api-usage" data-api-usage="summary"' . qa_api_usage_status_attributes('api-usage') . '>';
	if ($showlink) {
		$html .= '<a href="' . qa_path_html('api-usage') . '">' . qa_lang_html('api-usage/title') . '</a>';
	}
	$html .= '<p role="status">' . qa_lang_html('api-usage/loading') . '</p><p data-summary hidden>';
	$labels = array('totalRequests' => 'total', 'freeAllowance' => 'allowance', 'remainingFreeCalls' => 'remaining');
	foreach ($labels as $key => $label) {
		$html .= '<span class="qa-api-usage-value">' . qa_lang_html('api-usage/' . $label) .
			' <strong data-value="' . $key . '"></strong></span> ';
	}
	return $html . '</p><p class="qa-api-usage-warning" data-warning role="status" hidden>' . qa_lang_html('api-usage/warning') . '</p></section>';
}
