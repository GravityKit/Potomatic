#!/usr/bin/env node
/**
 * Posts a GitHub release to a Slack workflow webhook with four fields: product, version, link and
 * changelog.
 *
 * Usage: node .github/scripts/announce-release.js release.json [--dry-run]
 * where release.json is the output of `gh release view <tag> --json tagName,url,body`.
 * The webhook URL comes from the SLACK_RELEASE_NOTIFICATION_WEBHOOK environment variable.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const PRODUCT = 'Potomatic';

// Longest changelog sent, in bytes. Slack workflows have dropped the whole post for much longer text.
const CHANGELOG_MAX_BYTES = 12000;

const bytes = (text) => Buffer.byteLength(text, 'utf8');

/**
 * Release notes without HTML comments and without the leading "## <version>" heading, cut at a whole
 * line with a link to the full notes when too long for Slack.
 *
 * @param {string} body       - Release notes from GitHub.
 * @param {string} releaseUrl - URL of the release.
 * @returns {string} Changelog text for the Slack post.
 */
export function slackChangelog(body, releaseUrl) {
	const text = (body || '')
		.replace(/\r\n?/g, '\n')
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/^\s*##\s+v?\d[^\n]*\n/, '')
		.replace(/\n{3,}/g, '\n\n')
		.trim();

	if (bytes(text) <= CHANGELOG_MAX_BYTES) {
		return text;
	}

	const more = `\n\n…and more. Full changelog: ${releaseUrl}`;
	const kept = [];
	let size = bytes(more);

	for (const line of text.split('\n')) {
		const lineSize = bytes(line) + 1;

		if (size + lineSize > CHANGELOG_MAX_BYTES) {
			break;
		}

		kept.push(line);
		size += lineSize;
	}

	return kept.join('\n').trimEnd() + more;
}

async function main() {
	const webhook = process.env.SLACK_RELEASE_NOTIFICATION_WEBHOOK;
	const releasePath = process.argv[2];
	const dryRun = process.argv.includes('--dry-run');

	if (!webhook && !dryRun) {
		throw new Error('SLACK_RELEASE_NOTIFICATION_WEBHOOK is not set. Add it as a repository secret so releases can be announced in Slack.');
	}

	if (!releasePath) {
		throw new Error('Pass the path to the release JSON from `gh release view <tag> --json tagName,url,body`.');
	}

	const release = JSON.parse(readFileSync(releasePath, 'utf8'));
	const payload = {
		product: PRODUCT,
		version: release.tagName.replace(/^v/, ''),
		link: release.url,
		changelog: slackChangelog(release.body, release.url) || 'Release notes not available.',
	};

	if (dryRun) {
		console.log(JSON.stringify(payload, null, 2));

		return;
	}

	const response = await fetch(webhook, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(payload),
	});
	const reply = await response.text();

	if (/^\s*</.test(reply)) {
		throw new Error(`Slack answered with a web page (HTTP ${response.status}) instead of a webhook reply, so nothing was posted. SLACK_RELEASE_NOTIFICATION_WEBHOOK must be the workflow's webhook URL (https://hooks.slack.com/triggers/...), not its link (https://slack.com/shortcuts/...).`);
	}

	if (!reply.includes('"ok":true')) {
		throw new Error(`Slack did not accept the announcement for ${PRODUCT} ${payload.version} (HTTP ${response.status}): ${reply.slice(0, 300)}`);
	}

	console.log(`Announced ${PRODUCT} ${payload.version} in Slack.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().catch((error) => {
		console.error(error.message);
		process.exit(1);
	});
}
