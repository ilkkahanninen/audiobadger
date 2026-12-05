import { describe, expect, it } from 'vitest';
import { parseSpotifyEmbed, parseTidalEmbed } from './collections.ts';

// Trimmed from real embed pages.

function spotifyPage(entity: unknown): string {
  const data = { props: { pageProps: { state: { data: { entity } } } } };
  return `<html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script></body></html>`;
}

const spotifyTrack = (id: string, title: string, artist: string, duration: number) => ({
  uri: `spotify:track:${id}`,
  uid: 'e368d41f4549b2886d2d',
  title,
  subtitle: artist,
  isExplicit: false,
  duration,
  isPlayable: true,
  entityType: 'track',
});

const SPOTIFY_ALBUM = {
  type: 'album',
  name: 'Random Access Memories',
  title: 'Random Access Memories',
  subtitle: 'Daft Punk',
  visualIdentity: {
    image: [
      { url: 'https://image-cdn-fa.spotifycdn.com/image/300', maxHeight: 300, maxWidth: 300 },
      { url: 'https://image-cdn-fa.spotifycdn.com/image/64', maxHeight: 64, maxWidth: 64 },
      { url: 'https://image-cdn-fa.spotifycdn.com/image/640', maxHeight: 640, maxWidth: 640 },
    ],
  },
  trackList: [
    spotifyTrack('0dEIca2nhcxDUV8C5QkPYb', 'Give Life Back to Music', 'Daft Punk', 275386),
    spotifyTrack('3ctALmweZBapfBdFiIVpji', 'The Game of Love', 'Daft Punk', 322146),
  ],
};

describe('parseSpotifyEmbed', () => {
  it('reads an album', () => {
    expect(parseSpotifyEmbed(spotifyPage(SPOTIFY_ALBUM))).toEqual({
      kind: 'album',
      title: 'Random Access Memories',
      by: 'Daft Punk',
      artworkUrl: 'https://image-cdn-fa.spotifycdn.com/image/640',
      tracks: [
        {
          link: 'https://open.spotify.com/track/0dEIca2nhcxDUV8C5QkPYb',
          title: 'Give Life Back to Music',
          artist: 'Daft Punk',
          durationMs: 275386,
        },
        {
          link: 'https://open.spotify.com/track/3ctALmweZBapfBdFiIVpji',
          title: 'The Game of Love',
          artist: 'Daft Punk',
          durationMs: 322146,
        },
      ],
      truncated: false,
    });
  });

  it('keeps only songs of a playlist, and notes when the list stops at 100', () => {
    const episode = { uri: 'spotify:episode:4rOoJ6Egrf8K2IrywzwOMk', title: 'A podcast', subtitle: 'Someone', duration: 3_600_000 };
    const local = { uri: 'spotify:local:Artist:Album:Song:200', title: 'Song', subtitle: 'Artist', duration: 200_000 };
    const songs = Array.from({ length: 98 }, (_, i) =>
      spotifyTrack(`${String(i).padStart(2, '0')}EIca2nhcxDUV8C5QkPYb`, `Song ${i}`, 'Duran Duran, Bryan Adams', 220_626),
    );
    const parsed = parseSpotifyEmbed(
      spotifyPage({ type: 'playlist', name: 'All Out 80s', subtitle: 'Spotify', trackList: [episode, local, ...songs] }),
    );
    expect(parsed).toMatchObject({ kind: 'playlist', title: 'All Out 80s', by: 'Spotify', artworkUrl: null, truncated: true });
    expect(parsed!.tracks).toHaveLength(98);
    expect(parsed!.tracks[0]).toEqual({
      link: 'https://open.spotify.com/track/00EIca2nhcxDUV8C5QkPYb',
      title: 'Song 0',
      artist: 'Duran Duran, Bryan Adams',
      durationMs: 220_626,
    });
  });

  it('returns null for other pages', () => {
    expect(parseSpotifyEmbed('<html></html>')).toBeNull();
    expect(parseSpotifyEmbed(spotifyPage({ type: 'artist', name: 'Daft Punk', trackList: [] }))).toBeNull();
    expect(parseSpotifyEmbed('<script id="__NEXT_DATA__" type="application/json">{oops</script>')).toBeNull();
  });
});

const tidalItem = (id: string, index: number, title: string, artist: string, duration: string) => `<list-item tabindex="1" role="listitem" product-id="${id}" product-type="track" >
          <span slot="index">${index}</span>
          <span slot="play-icon"><svg xmlns="http://www.w3.org/2000/svg"><use href="/embed-resources/img/icons.svg#play" /></svg></span>
          <span slot="pause-icon"><svg xmlns="http://www.w3.org/2000/svg"><use href="/embed-resources/img/icons.svg#pause" /></svg></span>
          <span slot="title">${title}</span>
          <span slot="artist">${artist}</span>
          <time slot="duration">${duration}</time>
        </list-item>`;

function tidalPage(heading: string, artist: string, cover: string, items: string[]): string {
  return `<header><h1 class="media-album" title="Album">${heading}</h1>
    </header>
    <span class="media-artist" title="Artist">${artist}</span>
    </div>
    <img class="cover-art" src="${cover}/80x80.jpg" srcset="${cover}/80x80.jpg 80w, ${cover}/320x320.jpg 320w, ${cover}/640x640.jpg 640w, ${cover}/1280x1280.jpg 1280w" sizes="120px" alt="Cover art">
    <list-view>${items.join('')}</list-view>`;
}

describe('parseTidalEmbed', () => {
  const cover = 'https://resources.tidal.com/images/85819646/3b6b/4fd7/9680/f8f8a6503fce';

  it('reads an album, whose songs have the album artist', () => {
    const html = tidalPage(
      '<a href="https://tidal.com/album/5183501" target="_blank">Homework</a>',
      '<a href="https://tidal.com/artist/8847" target="_blank">Daft Punk</a>',
      cover,
      [tidalItem('5183502', 1, 'Daftendirekt', '', '2:44'), tidalItem('5183503', 2, 'WDPK 83.7 FM', '', '0:28')],
    );
    expect(parseTidalEmbed(html)).toEqual({
      kind: 'album',
      title: 'Homework',
      by: 'Daft Punk',
      artworkUrl: `${cover}/640x640.jpg`,
      tracks: [
        { link: 'https://tidal.com/browse/track/5183502', title: 'Daftendirekt', artist: 'Daft Punk', durationMs: 164_000 },
        { link: 'https://tidal.com/browse/track/5183503', title: 'WDPK 83.7 FM', artist: 'Daft Punk', durationMs: 28_000 },
      ],
      truncated: false,
    });
  });

  it('leaves the artist out on compilations', () => {
    const html = tidalPage('<a href="https://tidal.com/album/5183501">25th Anniversary of House Music</a>', 'Various Artists', cover, [
      tidalItem('5183502', 1, 'Acid Rain', '', '5:40'),
    ]);
    expect(parseTidalEmbed(html)!.tracks[0]).toEqual({
      link: 'https://tidal.com/browse/track/5183502',
      title: 'Acid Rain',
      artist: null,
      durationMs: 340_000,
    });
  });

  it('reads a playlist: several artists, entities, an hour-long song', () => {
    const html = tidalPage('<a href="https://tidal.com/playlist/1b418bb8-90a7-4f87-901d-707993838346">New Arrivals</a>', 'TIDAL', cover, [
      tidalItem(
        '584869956',
        1,
        'VOGUE (feat. Tame Impala &amp; FKA Twigs)',
        '<a href="https://tidal.com/artist/9279273" target="_blank">Don Toliver</a><a href="https://tidal.com/artist/3736815" target="_blank">Tame Impala</a><a href="https://tidal.com/artist/5037977" target="_blank">FKA twigs</a>',
        '3:08',
      ),
      tidalItem('584791181', 2, 'A long mix', '<a href="https://tidal.com/artist/28344561">LISA</a>', '1:02:03'),
    ]);
    expect(parseTidalEmbed(html)).toMatchObject({
      kind: 'playlist',
      title: 'New Arrivals',
      by: 'TIDAL',
      tracks: [
        { title: 'VOGUE (feat. Tame Impala & FKA Twigs)', artist: 'Don Toliver, Tame Impala, FKA twigs', durationMs: 188_000 },
        { title: 'A long mix', artist: 'LISA', durationMs: 3_723_000 },
      ],
      truncated: false,
    });
  });

  it('notes when the list stops at 50', () => {
    const items = Array.from({ length: 50 }, (_, i) => tidalItem(String(1000 + i), i + 1, `Song ${i}`, 'X', '3:00'));
    expect(parseTidalEmbed(tidalPage('<a href="https://tidal.com/playlist/x">Big</a>', 'TIDAL', cover, items))!.truncated).toBe(true);
  });

  it('returns null for other pages', () => {
    expect(parseTidalEmbed('<html><body>Not found</body></html>')).toBeNull();
  });
});
