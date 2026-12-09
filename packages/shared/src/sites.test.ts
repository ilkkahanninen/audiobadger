import { describe, expect, it } from 'vitest';
import { supportedSite } from './sites.ts';

describe('supportedSite', () => {
  it.each([
    ['https://www.mixcloud.com/someone/some-mix/', 'Mixcloud'],
    ['https://m.mixcloud.com/someone/some-mix/', 'Mixcloud'],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'YouTube'],
    ['https://youtu.be/dQw4w9WgXcQ', 'YouTube'],
    ['https://music.youtube.com/watch?v=dQw4w9WgXcQ', 'YouTube Music'],
    ['https://soundcloud.com/artist/track', 'SoundCloud'],
    ['https://artist.bandcamp.com/track/song', 'Bandcamp'],
    ['https://www.nts.live/shows/x/episodes/y', 'NTS'],
    ['HTTPS://WWW.MIXCLOUD.COM./x/', 'Mixcloud'],
  ])('names %s', (link, name) => {
    expect(supportedSite(link)).toBe(name);
  });

  it('shows the domain of sites without a name', () => {
    expect(supportedSite('https://www.americastestkitchen.com/episode/1')).toBe('americastestkitchen.com');
  });

  it.each([
    'https://example.com/song',
    'https://mixcloud.com.example.com/x',
    'https://notmixcloud.com/x',
    'https://www.mixcloud.com@192.168.1.1/x',
    'https://192.168.1.1/x',
    'http://localhost:8080/x',
    'http://[::1]/x',
    'ftp://mixcloud.com/x',
    'not a link',
  ])('refuses %s', (link) => {
    expect(supportedSite(link)).toBeNull();
  });

  it('refuses links that lead anywhere, though they are on a supported site', () => {
    expect(supportedSite('https://t.co/abc')).toBeNull();
    expect(supportedSite('https://consent.youtube.com/m?continue=http://192.168.1.1/')).toBeNull();
    expect(supportedSite('https://l.facebook.com/l.php?u=http://192.168.1.1/')).toBeNull();
  });

  it('leaves out adult sites', () => {
    for (const host of ['pornhub.com', 'xhamster.com', 'xvideos.com', 'spankbang.com', 'redgifs.com', 'chaturbate.com']) {
      expect(supportedSite(`https://www.${host}/x`)).toBeNull();
    }
  });
});
