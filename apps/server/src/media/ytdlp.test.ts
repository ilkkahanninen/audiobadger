import { describe, expect, it } from 'vitest';
import { infoFromJson, playlistFromJson, searchResultsFromJson, soundcloudResultsFromJson } from './ytdlp.ts';

// Shaped like `yt-dlp --flat-playlist -J` output.

describe('playlistFromJson', () => {
  it('reads a YouTube playlist, leaving out private and deleted videos', () => {
    const entry = (id: string, title: string, duration: number | null) => ({
      _type: 'url',
      ie_key: 'Youtube',
      id,
      url: `https://www.youtube.com/watch?v=${id}`,
      title,
      duration,
      channel: 'Rick Astley',
      uploader: 'Rick Astley',
      thumbnails: [{ url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` }],
    });
    const parsed = playlistFromJson({
      _type: 'playlist',
      extractor_key: 'YoutubeTab',
      title: 'Popular Music Videos',
      uploader: 'Music',
      channel: 'Music',
      playlist_count: 3,
      thumbnails: [{ url: 'https://i.ytimg.com/small.jpg' }, { url: 'https://i.ytimg.com/large.jpg' }],
      entries: [entry('dQw4w9WgXcQ', 'Never Gonna Give You Up', 213), entry('aaaaaaaaaaa', '[Private video]', null), entry('bbbbbbbbbbb', 'Together Forever', 205.4)],
    });
    expect(parsed).toEqual({
      kind: 'playlist',
      title: 'Popular Music Videos',
      by: 'Music',
      artworkUrl: 'https://i.ytimg.com/large.jpg',
      tracks: [
        { link: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'Never Gonna Give You Up', artist: 'Rick Astley', durationMs: 213_000 },
        { link: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', title: 'Together Forever', artist: 'Rick Astley', durationMs: 205_400 },
      ],
      truncated: false,
    });
  });

  it('titles SoundCloud songs from their links', () => {
    const parsed = playlistFromJson({
      _type: 'playlist',
      extractor_key: 'SoundcloudSet',
      title: 'Soulhack',
      uploader: 'Forss',
      thumbnail: 'https://i1.sndcdn.com/artworks-original.jpg',
      playlist_count: 2,
      entries: [
        { _type: 'url', ie_key: 'Soundcloud', id: '1', url: 'https://soundcloud.com/forss/flickermood' },
        { _type: 'url', ie_key: 'Soundcloud', id: '2', url: 'https://soundcloud.com/forss/city_ports%C3%A5' },
      ],
    });
    expect(parsed).toMatchObject({ kind: 'playlist', title: 'Soulhack', by: 'Forss', artworkUrl: 'https://i1.sndcdn.com/artworks-original.jpg' });
    expect(parsed.tracks.map((t) => t.title)).toEqual(['Flickermood', 'City portså']);
    expect(parsed.tracks[0]).toMatchObject({ artist: null, durationMs: null });
  });

  it('reads a Bandcamp album, which has no durations', () => {
    const parsed = playlistFromJson({
      _type: 'playlist',
      extractor_key: 'BandcampAlbum',
      title: 'Weather',
      uploader: null,
      playlist_count: 1,
      entries: [{ _type: 'url', ie_key: 'Bandcamp', id: 'x', url: 'https://tycho.bandcamp.com/track/pink-and-blue', title: 'Pink & Blue' }],
    });
    expect(parsed).toEqual({
      kind: 'album',
      title: 'Weather',
      by: null,
      artworkUrl: null,
      tracks: [{ link: 'https://tycho.bandcamp.com/track/pink-and-blue', title: 'Pink & Blue', artist: null, durationMs: null }],
      truncated: false,
    });
  });

  it('notes when there are more songs than listed', () => {
    const entries = [{ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', title: 'A' }];
    expect(playlistFromJson({ title: 'Big', playlist_count: 500, entries }).truncated).toBe(true);
  });
});

describe('searchResultsFromJson', () => {
  it('reads videos, with square-friendly thumbnails, and leaves out live streams', () => {
    const results = searchResultsFromJson({
      _type: 'playlist',
      entries: [
        { id: '5NV6Rdv1a3I', title: 'Daft Punk - Get Lucky (Official Audio)', channel: 'Daft Punk', duration: 249, live_status: null },
        { id: 'jfKfPfyJRdk', title: 'lofi hip hop radio', channel: 'Lofi Girl', duration: null, live_status: 'is_live' },
        { id: 'XPFJOMBmn0E', title: 'Get Lucky // Rehearsal', uploader: 'Archives', duration: 340.5, live_status: 'was_live' },
        { id: 'aaaaaaaaaaa', title: 'Premiere', channel: 'X', live_status: 'is_upcoming' },
      ],
    });
    expect(results).toEqual([
      {
        id: '5NV6Rdv1a3I',
        url: 'https://www.youtube.com/watch?v=5NV6Rdv1a3I',
        title: 'Daft Punk - Get Lucky (Official Audio)',
        channel: 'Daft Punk',
        durationMs: 249_000,
        artworkUrl: 'https://i.ytimg.com/vi/5NV6Rdv1a3I/mqdefault.jpg',
      },
      {
        id: 'XPFJOMBmn0E',
        url: 'https://www.youtube.com/watch?v=XPFJOMBmn0E',
        title: 'Get Lucky // Rehearsal',
        channel: 'Archives',
        durationMs: 340_500,
        artworkUrl: 'https://i.ytimg.com/vi/XPFJOMBmn0E/mqdefault.jpg',
      },
    ]);
  });
});

describe('soundcloudResultsFromJson', () => {
  const thumbs = (base: string) =>
    ['large', 't300x300', 'crop', 't500x500', 'original'].map((id, i) => ({
      id,
      url: `${base}-${id}.jpg`,
      ...(id === 'original' ? {} : { width: [100, 300, 400, 500][i], height: [100, 300, 400, 500][i] }),
    }));

  it('reads songs with their uploader and 300 px cover, leaving out 30-second previews', () => {
    const results = soundcloudResultsFromJson({
      _type: 'playlist',
      entries: [
        // Shaped like `yt-dlp -J --flat-playlist scsearchN:…` output.
        {
          _type: 'url',
          ie_key: 'Soundcloud',
          id: '254111945',
          url: 'https://api.soundcloud.com/tracks/soundcloud%3Atracks%3A254111945',
          webpage_url: 'https://soundcloud.com/daftpunkofficialmusic/get-lucky',
          title: 'Get Lucky (feat. Pharrell Williams and Nile Rodgers)',
          uploader: 'Daft Punk',
          duration: 30.0,
          thumbnails: thumbs('https://i1.sndcdn.com/a'),
        },
        {
          _type: 'url',
          ie_key: 'Soundcloud',
          id: '88335161',
          webpage_url: 'https://soundcloud.com/eldjkb/get-lucky-original-version',
          title: 'Get Lucky [Original Version] - Daft Punk',
          uploader: 'DJ KB',
          duration: 246.381,
          thumbnails: thumbs('https://i1.sndcdn.com/b').filter((t) => t.id !== 't300x300'),
        },
        { _type: 'url', ie_key: 'Soundcloud', id: '1', title: 'No page link', duration: 100 },
        {
          _type: 'url',
          ie_key: 'Soundcloud',
          id: 30117384,
          webpage_url: 'https://soundcloud.com/someone/get-lucky-cover',
          title: 'Get Lucky (cover)',
          uploader: 'Someone',
          duration: 201.5,
          thumbnails: thumbs('https://i1.sndcdn.com/c'),
        },
      ],
    });
    expect(results).toEqual([
      {
        id: '88335161',
        url: 'https://soundcloud.com/eldjkb/get-lucky-original-version',
        title: 'Get Lucky [Original Version] - Daft Punk',
        channel: 'DJ KB',
        durationMs: 246_381,
        // No 300 px cover: the largest with a known size.
        artworkUrl: 'https://i1.sndcdn.com/b-t500x500.jpg',
      },
      {
        id: '30117384',
        url: 'https://soundcloud.com/someone/get-lucky-cover',
        title: 'Get Lucky (cover)',
        channel: 'Someone',
        durationMs: 201_500,
        artworkUrl: 'https://i1.sndcdn.com/c-t300x300.jpg',
      },
    ]);
  });
});

describe('infoFromJson', () => {
  const base = {
    extractor_key: 'Soundcloud',
    id: '254111945',
    webpage_url: 'https://soundcloud.com/daftpunkofficialmusic/get-lucky',
    title: 'Get Lucky',
    uploader: 'Daft Punk',
    duration: 30.0,
  };

  it('reads a song', () => {
    expect(infoFromJson({ ...base, formats: [{ format_id: 'hls_aac_160k' }] }, 'https://on.soundcloud.com/x')).toEqual({
      sourceRef: 'Soundcloud:254111945',
      webpageUrl: 'https://soundcloud.com/daftpunkofficialmusic/get-lucky',
      title: 'Get Lucky',
      artist: 'Daft Punk',
      durationMs: 30_000,
      artworkUrl: null,
      isLive: false,
      previewOnly: false,
    });
  });

  it('notices when SoundCloud has only a preview of it', () => {
    const preview = { ...base, formats: [{ format_id: 'hls_mp3_1_0_preview' }, { format_id: 'http_mp3_1_0_preview' }] };
    expect(infoFromJson(preview, base.webpage_url).previewOnly).toBe(true);
    const mixed = { ...base, formats: [{ format_id: 'hls_mp3_1_0_preview' }, { format_id: 'hls_aac_160k' }] };
    expect(infoFromJson(mixed, base.webpage_url).previewOnly).toBe(false);
    expect(infoFromJson(base, base.webpage_url).previewOnly).toBe(false);
  });
});
