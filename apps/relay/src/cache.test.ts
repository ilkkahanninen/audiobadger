import { describe, expect, it } from 'vitest';
import { ResponseCache } from './cache.ts';

const entry = (bytes: number, headers = {}) => ({ status: 200, headers, body: Buffer.alloc(bytes) });

describe('ResponseCache', () => {
  it('drops the least recently used first when full', () => {
    const cache = new ResponseCache(300);
    cache.set('/a', entry(100));
    cache.set('/b', entry(100));
    cache.set('/c', entry(100));
    cache.get('/a');
    cache.set('/d', entry(100));
    expect(cache.get('/b')).toBeUndefined();
    expect(cache.get('/a')).toBeDefined();
    expect(cache.get('/c')).toBeDefined();
    expect(cache.get('/d')).toBeDefined();
  });

  it('never keeps responses that set cookies, vary, or are too large', () => {
    const cache = new ResponseCache(10 * 1024 * 1024);
    cache.set('/cookie', entry(10, { 'set-cookie': 'a=b' }));
    cache.set('/vary', entry(10, { vary: 'accept' }));
    cache.set('/big', entry(1024 * 1024 + 1));
    expect(cache.size).toBe(0);
  });

  it('replacing an entry counts its size once', () => {
    const cache = new ResponseCache(250);
    cache.set('/a', entry(100));
    cache.set('/a', entry(100));
    cache.set('/b', entry(100));
    expect(cache.size).toBe(2);
  });

  it('clear empties it', () => {
    const cache = new ResponseCache(1000);
    cache.set('/a', entry(100));
    cache.clear();
    expect(cache.get('/a')).toBeUndefined();
  });
});
