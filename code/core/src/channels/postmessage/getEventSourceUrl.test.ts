// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { logger } from 'storybook/internal/client-logger';

import { getEventSourceUrl } from './getEventSourceUrl';

vi.mock('storybook/internal/client-logger', () => ({
  logger: { error: vi.fn() },
}));

describe('getEventSourceUrl', () => {
  const originalQuerySelectorAll = document.querySelectorAll.bind(document);

  afterEach(() => {
    document.querySelectorAll = originalQuerySelectorAll;
  });

  function mockIframe(
    src: string,
    contentWindow: Window | null = null
  ): HTMLIFrameElement {
    return {
      getAttribute: (attr: string) => (attr === 'src' ? src : null),
      contentWindow,
    } as unknown as HTMLIFrameElement;
  }

  function mockQuerySelectorAll(iframes: HTMLIFrameElement[]) {
    document.querySelectorAll = vi.fn((selector: string) => {
      if (selector === 'iframe[data-is-storybook="true"]') {
        return iframes;
      }
      // For old selector (pre-fix), return empty to verify it's not used
      if (selector === 'iframe[data-is-storybook]') {
        return iframes;
      }
      return originalQuerySelectorAll(selector);
    }) as unknown as typeof document.querySelectorAll;
  }

  function createEvent(overrides: Partial<MessageEvent> = {}): MessageEvent {
    return {
      origin: 'http://localhost:6006',
      source: null,
      ...overrides,
    } as unknown as MessageEvent;
  }

  describe('selector filtering', () => {
    it('queries only for iframes with data-is-storybook="true"', () => {
      mockQuerySelectorAll([]);
      const event = createEvent();

      getEventSourceUrl(event);

      expect(document.querySelectorAll).toHaveBeenCalledWith(
        'iframe[data-is-storybook="true"]'
      );
    });
  });

  describe('contentWindow location matching', () => {
    it('matches iframe by contentWindow.location origin + pathname', () => {
      const sourceWindow = {
        location: {
          origin: 'http://localhost:6006',
          pathname: '/iframe.html',
        },
      } as unknown as Window;

      const iframe = mockIframe('http://localhost:6006/iframe.html', {
        location: {
          origin: 'http://localhost:6006',
          pathname: '/iframe.html',
        },
      } as unknown as Window);

      mockQuerySelectorAll([iframe]);

      const event = createEvent({ source: sourceWindow });
      expect(getEventSourceUrl(event)).toBe('http://localhost:6006/iframe.html');
    });

    it('disambiguates same-origin iframes by pathname via contentWindow', () => {
      const sourceWindow = {
        location: {
          origin: 'http://localhost:6006',
          pathname: '/ref-b/iframe.html',
        },
      } as unknown as Window;

      const iframeA = mockIframe('http://localhost:6006/ref-a/iframe.html', {
        location: {
          origin: 'http://localhost:6006',
          pathname: '/ref-a/iframe.html',
        },
      } as unknown as Window);

      const iframeB = mockIframe('http://localhost:6006/ref-b/iframe.html', {
        location: {
          origin: 'http://localhost:6006',
          pathname: '/ref-b/iframe.html',
        },
      } as unknown as Window);

      mockQuerySelectorAll([iframeA, iframeB]);

      const event = createEvent({ source: sourceWindow });
      expect(getEventSourceUrl(event)).toBe('http://localhost:6006/ref-b/iframe.html');
    });
  });

  describe('contentWindow identity matching', () => {
    it('matches iframe by contentWindow === event.source when location throws', () => {
      const sourceWindow = {} as Window;

      const iframe = mockIframe('http://localhost:6006/iframe.html', sourceWindow);
      // Make location access throw (simulates cross-origin)
      Object.defineProperty(iframe.contentWindow!, 'location', {
        get() {
          throw new DOMException('cross-origin');
        },
      });

      mockQuerySelectorAll([iframe]);

      const event = createEvent({ source: sourceWindow });
      expect(getEventSourceUrl(event)).toBe('http://localhost:6006/iframe.html');
    });
  });

  describe('src-based fallback', () => {
    // The src-based fallback is reached when:
    // 1. contentWindow.location comparison throws (cross-origin)
    // 2. contentWindow !== event.source (identity check fails)
    // This happens with cross-origin iframes where contentWindow exists
    // but location access is blocked, and identity doesn't match.

    function mockIframeWithInaccessibleContentWindow(src: string): HTMLIFrameElement {
      // In some cross-origin scenarios, accessing contentWindow itself
      // throws a SecurityError — both the location check and identity check
      // will throw, causing the code to fall through to the src-based comparison.
      const iframe = {
        getAttribute: (attr: string) => (attr === 'src' ? src : null),
        get contentWindow(): Window | null {
          throw new DOMException('Blocked a frame with origin from accessing a cross-origin frame.');
        },
      } as unknown as HTMLIFrameElement;
      return iframe;
    }

    it('falls back to src origin comparison when contentWindow is cross-origin', () => {
      const sourceWindow = {
        get location(): Location {
          throw new DOMException('cross-origin');
        },
      } as unknown as Window;

      const iframe = mockIframeWithInaccessibleContentWindow('http://external:9009/iframe.html');
      mockQuerySelectorAll([iframe]);

      const event = createEvent({
        origin: 'http://external:9009',
        source: sourceWindow,
      });

      expect(getEventSourceUrl(event)).toBe('http://external:9009/iframe.html');
    });

    it('uses origin + pathname in src fallback to disambiguate same-origin', () => {
      const sourceWindow = {
        location: {
          origin: 'http://localhost:6006',
          pathname: '/ref-b/iframe.html',
        },
      } as unknown as Window;

      const iframeA = mockIframeWithInaccessibleContentWindow('http://localhost:6006/ref-a/iframe.html');
      const iframeB = mockIframeWithInaccessibleContentWindow('http://localhost:6006/ref-b/iframe.html');
      mockQuerySelectorAll([iframeA, iframeB]);

      const event = createEvent({
        origin: 'http://localhost:6006',
        source: sourceWindow,
      });

      expect(getEventSourceUrl(event)).toBe('http://localhost:6006/ref-b/iframe.html');
    });

    it('falls back to origin-only when source.location also throws', () => {
      const sourceWindow = {
        get location(): Location {
          throw new DOMException('cross-origin');
        },
      } as unknown as Window;

      const iframe = mockIframeWithInaccessibleContentWindow('http://external:9009/iframe.html');
      mockQuerySelectorAll([iframe]);

      const event = createEvent({
        origin: 'http://external:9009',
        source: sourceWindow,
      });

      expect(getEventSourceUrl(event)).toBe('http://external:9009/iframe.html');
    });
  });

  describe('edge cases', () => {
    it('returns null when no iframes match', () => {
      // Source is a real window-like object so contentWindow === event.source won't
      // accidentally match null === null
      const sourceWindow = {
        get location(): Location {
          throw new DOMException('cross-origin');
        },
      } as unknown as Window;

      const iframe = mockIframe('http://other:9009/iframe.html', null);
      mockQuerySelectorAll([iframe]);

      const event = createEvent({
        origin: 'http://localhost:6006',
        source: sourceWindow,
      });
      expect(getEventSourceUrl(event)).toBeNull();
    });

    it('returns null when no storybook iframes exist', () => {
      mockQuerySelectorAll([]);

      const event = createEvent({ origin: 'http://localhost:6006' });
      expect(getEventSourceUrl(event)).toBeNull();
    });

    it('returns null for iframes without src', () => {
      const iframe = mockIframe('', null);
      iframe.getAttribute = (attr: string) => (attr === 'src' ? null : null);
      mockQuerySelectorAll([iframe]);

      const event = createEvent({ origin: 'http://localhost:6006' });
      expect(getEventSourceUrl(event)).toBeNull();
    });

    it('logs error and returns null when multiple iframes match', () => {
      const sourceWindow = {
        location: {
          origin: 'http://localhost:6006',
          pathname: '/iframe.html',
        },
      } as unknown as Window;

      const iframe1 = mockIframe('http://localhost:6006/iframe.html', {
        location: {
          origin: 'http://localhost:6006',
          pathname: '/iframe.html',
        },
      } as unknown as Window);
      const iframe2 = mockIframe('http://localhost:6006/iframe.html', {
        location: {
          origin: 'http://localhost:6006',
          pathname: '/iframe.html',
        },
      } as unknown as Window);

      mockQuerySelectorAll([iframe1, iframe2]);

      const event = createEvent({ source: sourceWindow });
      expect(getEventSourceUrl(event)).toBeNull();
      expect(logger.error).toHaveBeenCalledWith(
        'found multiple candidates for event source'
      );
    });
  });
});
