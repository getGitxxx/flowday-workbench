import test from 'node:test';
import assert from 'node:assert/strict';
import { maskWebhookUrl, maskSecret } from '../lib/secret-box.js';
import { buildFeishuText } from '../lib/notification-channels/feishu.js';

process.env.APP_SECRET = process.env.APP_SECRET || 'unit-app-secret-0123456789';

const { normalizeChannelsInput } = await import('../lib/notification-settings.js');

test('masks webhook path tokens and query secrets', () => {
  const masked = maskWebhookUrl('https://open.feishu.cn/open-apis/bot/v2/hook/abcd1234SECRET?token=query');
  assert.match(masked, /open\.feishu\.cn\/open-apis\/bot\/v2\/hook/);
  assert.doesNotMatch(masked, /abcd1234SECRET/);
  assert.doesNotMatch(masked, /query/);
  assert.equal(maskSecret('abcdefgh1234'), '••••••••1234');
});

test('validates channel type, URL and event subscription', () => {
  assert.throws(() => normalizeChannelsInput([{
    type: 'feishu',
    destination: 'https://example.com/hook',
    events: ['reminder.due']
  }]), /飞书/);

  assert.throws(() => normalizeChannelsInput([{
    type: 'webhook',
    destination: 'not-a-url',
    events: ['reminder.due']
  }]), /合法 URL/);

  assert.throws(() => normalizeChannelsInput([{
    type: 'webhook',
    destination: 'https://example.com/hook',
    events: []
  }]), /至少订阅一个事件/);

  const [channel] = normalizeChannelsInput([{
    type: 'webhook',
    name: 'Ops',
    destination: 'https://example.com/hook',
    events: ['reminder.due', 'unknown.event']
  }]);
  assert.equal(channel.name, 'Ops');
  assert.deepEqual(channel.events, ['reminder.due']);
  assert.match(channel.id, /^ch_/);
});

test('keeps existing destination when edit form submits a blank value', () => {
  const [channel] = normalizeChannelsInput(
    [{ id: 'ch_existing', type: 'feishu', events: ['report.daily'] }],
    [{
      id: 'ch_existing',
      type: 'feishu',
      destination: 'https://open.feishu.cn/hook/secret',
      secret: 'sign-secret',
      events: ['report.daily']
    }]
  );
  assert.equal(channel.destination, 'https://open.feishu.cn/hook/secret');
  assert.equal(channel.secret, 'sign-secret');
});

test('builds bounded Feishu text messages', () => {
  const message = buildFeishuText({ title: '标题', body: '正文' });
  assert.equal(message.msg_type, 'text');
  assert.match(message.content.text, /标题[\s\S]*正文/);
});
