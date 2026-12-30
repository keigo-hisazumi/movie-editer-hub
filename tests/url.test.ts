import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

describe('normalizeUrl', () => {
  it('http:// とポートを補う', async () => {
    document.body.innerHTML = '<div id="app"></div>';
    const { normalizeUrl } = await import('../src/main');
    expect(normalizeUrl('')).toBe('http://127.0.0.1:8765');
    expect(normalizeUrl('mac-mini.local')).toBe('http://mac-mini.local:8765');
    expect(normalizeUrl('http://mac-mini.local:9000/')).toBe('http://mac-mini.local:9000');
  });
});
