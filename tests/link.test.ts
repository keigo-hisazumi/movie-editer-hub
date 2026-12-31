import { describe, expect, it } from 'vitest';
import { studioLink } from '../src/lib/link';

describe('studioLink', () => {
  it('動画名・トピック・本体の URL をリンクにする', () => {
    const l = studioLink({ video: '20261028', topic: 3, serve: 'http://127.0.0.1:8765' });
    expect(l).toBe('mestudio://open?video=20261028&topic=3&serve=http%3A%2F%2F127.0.0.1%3A8765');
    const u = new URL(l!);
    expect(u.protocol).toBe('mestudio:');
    expect(u.searchParams.get('serve')).toBe('http://127.0.0.1:8765');
  });

  it('日本語・空白の入った動画名も戻せる', () => {
    const l = studioLink({ video: ' 雑談 1017 ', topic: 12, serve: 'http://mac-mini.local:8765' })!;
    expect(new URL(l).searchParams.get('video')).toBe('雑談 1017');
  });

  it('動画名が空・トピックが正の整数でなければ作らない', () => {
    expect(studioLink({ video: ' ', topic: 1, serve: 'x' })).toBeNull();
    expect(studioLink({ video: 'a', topic: 0, serve: 'x' })).toBeNull();
    expect(studioLink({ video: 'a', topic: 1.5, serve: 'x' })).toBeNull();
  });
});
