import test from 'node:test';
import assert from 'node:assert/strict';
import { notificationFocusTarget } from '../public/js/notifications.js';

const control = (key, disabled = false) => ({ dataset:{ alertFocus:key }, disabled });

test('notification redraw restores the same enabled control, not a stale node', () => {
  const button = control('save');
  const input = control('forecast');
  const controls = [control('heading'), button, input, control('match-fixture_12')];
  assert.equal(notificationFocusTarget(controls, 'save'), button);
  assert.equal(notificationFocusTarget(controls, 'forecast'), input);
  assert.equal(notificationFocusTarget(controls, 'match-fixture_12'), controls[3]);
  assert.equal(notificationFocusTarget(controls, null), null);
});

test('removed notification controls transfer focus to their logical replacements', () => {
  const feed = control('feed');
  const heading = control('heading');
  const launch = control('open-telegram');
  const telegram = control('telegram');
  const pair = control('pair');
  assert.equal(notificationFocusTarget([heading, feed], 'read'), feed);
  assert.equal(notificationFocusTarget([heading, launch], 'pair'), launch);
  assert.equal(notificationFocusTarget([heading, telegram], 'check'), telegram);
  assert.equal(notificationFocusTarget([heading, telegram], 'open-telegram'), telegram);
  assert.equal(notificationFocusTarget([heading, pair], 'disconnect'), pair);
  assert.equal(notificationFocusTarget([heading, pair], 'open-telegram'), pair);
  assert.equal(notificationFocusTarget([heading, pair], 'check'), pair);
  assert.equal(notificationFocusTarget([heading, control('save', true)], 'save'), heading);
});
