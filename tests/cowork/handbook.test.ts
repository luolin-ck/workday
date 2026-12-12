import {expect, it} from 'vitest';
import {fixture} from '../fixtures/chat-service';

it('exposes an empty personal handbook separately from project knowledge on first launch', async () => {
  const {service} = await fixture();
  const state = await service.call('state.get', {});
  expect(state.handbook).toEqual({claims: [], cases: [], sources: [], predictions: []});
  expect(state.knowledge).toEqual([]);
});
