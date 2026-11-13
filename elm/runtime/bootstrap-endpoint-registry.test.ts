// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest';
import { assertEndpointRegistry, createBrowserRuntime } from './bootstrap';

const url = 'wss://eshmaki.me:8080';

describe('runtime endpoint registry', () => {
  it('rejects two entries for the same canonical URL at boot', () => {
    const config = {
      networkId: 'onyx-main', endpointId: 'b', trustedEndpoints: ['a', 'b'], initialUrl: url,
      endpointRegistry: [
        { url, networkId: 'onyx-main', endpointId: 'a' },
        { url: 'wss://eshmaki.me:8080/', networkId: 'onyx-main', endpointId: 'b' },
      ],
      onLines: () => {},
    };
    expect(() => assertEndpointRegistry(config)).toThrow(/duplicate runtime endpoint registry url/u);
    expect(() => createBrowserRuntime(config)).toThrow(/duplicate runtime endpoint registry url/u);
  });

  it('requires the boot endpoint id to be the one connect resolves for initialUrl', () => {
    const registry = [{ url, networkId: 'onyx-main', endpointId: 'a' }];
    expect(() => assertEndpointRegistry({ networkId: 'onyx-main', endpointId: 'b', initialUrl: url, endpointRegistry: registry }))
      .toThrow(/disagrees/u);
    expect(() => assertEndpointRegistry({ networkId: 'onyx-main', endpointId: 'a', initialUrl: `${url}/`, endpointRegistry: registry })).not.toThrow();
    // A custom endpoint outside the registry keeps its own scoped identity.
    expect(() => assertEndpointRegistry({ networkId: 'custom:wss://x.test/', endpointId: 'custom:wss://x.test/', initialUrl: 'wss://x.test/', endpointRegistry: registry })).not.toThrow();
  });
});
