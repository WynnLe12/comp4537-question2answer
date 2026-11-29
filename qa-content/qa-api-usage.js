(function () {
	'use strict';

	const number = new Intl.NumberFormat();
	const prefix = 'QA_AJAX_RESPONSE\n';

	async function load(panel, after) {
		const body = new URLSearchParams({
			qa: 'ajax', qa_operation: 'api_usage', qa_root, qa_request, code: panel.dataset.code, view: panel.dataset.apiUsage
		});
		if (after !== null) body.set('after', after);
		const response = await fetch(qa_root, { method: 'POST', credentials: 'same-origin', body });
		const text = await response.text();
		if (!response.ok || !text.startsWith(prefix)) throw new Error('unavailable');
		const data = JSON.parse(text.slice(prefix.length));
		if (data.error) throw new Error(data.error.code);
		return data;
	}

	function appendRows(panel, name, keys, rows) {
		const body = panel.querySelector('[data-rows="' + name + '"]');
		for (const row of rows) {
			const tr = body.insertRow();
			for (const key of keys) {
				tr.insertCell().textContent = key === 'totalRequests' ? number.format(row[key]) : row[key];
			}
		}
		panel.querySelector('[data-empty="' + name + '"]').hidden = body.rows.length > 0;
	}

	function initializePanel(panel) {
		const status = panel.querySelector('[role="status"]');
		const admin = panel.dataset.apiUsage === 'admin';
		const more = panel.querySelector('[data-more]');
		let after = null;
		let running = false;
		let pending = false;

		async function refresh() {
			if (running) {
				pending = true;
				return;
			}
			running = true;
			if (more) more.disabled = true;
			panel.setAttribute('aria-busy', 'true');
			status.textContent = panel.dataset.loading;
			try {
				const data = await load(panel, after);
				if (admin) {
					if (after === null) appendRows(panel, 'endpoints', ['method', 'endpoint', 'totalRequests'], data.endpoints);
					appendRows(panel, 'users', ['handle', 'email', 'totalRequests'], data.users);
					after = data.nextAfter;
					more.hidden = after === null;
					panel.querySelector('[data-tables]').hidden = false;
				} else {
					for (const value of panel.querySelectorAll('[data-value]')) {
						value.textContent = number.format(data[value.dataset.value]);
					}
					panel.querySelector('[data-summary]').hidden = false;
					panel.querySelector('[data-warning]').hidden = !data.allowanceExhausted;
				}
				status.textContent = '';
			} catch (error) {
				const code = error.message;
				status.textContent = ['signIn', 'forbidden', 'expired'].includes(code) ? panel.dataset[code] : panel.dataset.unavailable;
				if (!admin) {
					panel.querySelector('[data-summary]').hidden = true;
					panel.querySelector('[data-warning]').hidden = true;
				}
			} finally {
				running = false;
				if (more) more.disabled = false;
				panel.setAttribute('aria-busy', 'false');
				if (pending) {
					pending = false;
					refresh();
				}
			}
		}
		if (admin) {
			more.addEventListener('click', refresh);
		} else {
			document.addEventListener('qa:api-usage-refresh', refresh);
			window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
			if (window.jQuery) window.jQuery(document).ajaxComplete(refresh);
		}
		refresh();
	}

	function initialize() {
		for (const panel of document.querySelectorAll('[data-api-usage]')) initializePanel(panel);
	}
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true });
	else initialize();
}());
