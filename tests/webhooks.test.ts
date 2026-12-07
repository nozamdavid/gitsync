import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  extractWebhookRepoSlug,
  verifyWebhookSignature,
} from '../src/server/routes/webhooks.js';

describe('Incoming push webhook helpers', () => {
  it('verifies GitHub/Gitea HMAC-SHA256 signatures and GitLab/GitSync tokens', () => {
    const secret = 'my-super-secret';
    const body = JSON.stringify({ repository: { name: 'GitSync' } });
    const sig = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');

    expect(verifyWebhookSignature(body, secret, { githubSig: sig })).toBe(true);
    expect(verifyWebhookSignature(body, secret, { githubSig: 'sha256=deadbeef' })).toBe(false);
    expect(verifyWebhookSignature(body, secret, { gitlabToken: secret })).toBe(true);
    expect(verifyWebhookSignature(body, secret, { gitlabToken: 'wrong' })).toBe(false);
    expect(verifyWebhookSignature(body, secret, { gitsyncToken: secret })).toBe(true);
    expect(verifyWebhookSignature(body, secret, {})).toBe(false);
  });

  it('extracts normalized repository slugs from GitHub, GitLab, and Tangled payloads', () => {
    expect(extractWebhookRepoSlug({ repository: { name: 'GitSync' } })).toBe('gitsync');
    expect(extractWebhookRepoSlug({ project: { path: 'My-Project' } })).toBe('my-project');
    expect(extractWebhookRepoSlug({ repoSlug: 'Core' })).toBe('core');
    expect(extractWebhookRepoSlug({ repo: { slug: 'Knot-Docker' } })).toBe('knot-docker');
    expect(extractWebhookRepoSlug({})).toBeNull();
  });
});
