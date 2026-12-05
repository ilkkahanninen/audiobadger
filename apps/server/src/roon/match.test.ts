import { describe, expect, it } from 'vitest';
import { normalize, pickTrack, primaryArtist, searchTitle, splitTitle, stripMarkup } from './match.ts';

// Roon's "Tracks" results for "Daft Punk Get Lucky", in Roon's order.
const GET_LUCKY = [
  ['Get Lucky (Daft Punk Remix)', 'Thomas Bangalter, Pharrell Williams, Guy‐Manuel de Homem‐Christo, Nile Rodgers, Daft Punk, Florian Lagatta'],
  ['Daft Punk - Get Lucky', 'Various Artists'],
  ['Get Lucky (feat. Pharrell Williams and Nile Rodgers)', 'Thomas Bangalter, Pharrell Williams, Guy‐Manuel de Homem‐Christo, Nile Rodgers, Daft Punk'],
  ['Get Lucky (Originally Performed By Daft Punk and Pharrell Williams) (Bossa Nova Version)', 'Nile Rodgers, Thomas Bangalter, Guy‐Manuel de Homem‐Christo'],
  ['Get Lucky (ft. Pharrell Williams and Nile Rodgers) (Drumless Edition)', 'Thomas Bangalter, Pharrell Williams, Guy‐Manuel de Homem‐Christo, Nile Rodgers, Chris Caswell, Daft Punk'],
  ['Get Lucky', 'The Smooth Jazz All Stars'],
  ['Get Lucky', 'Thomas Bangalter, Pharrell Williams, Guy‐Manuel de Homem‐Christo, Nile Rodgers, Vitamin String Quartet'],
  ['Get Lucky', 'Baby Rockstar, Daft Punk, Nile Rodgers, Pharrell Williams'],
].map(([title, subtitle]) => ({ title: title!, subtitle: subtitle! }));
const ORIGINAL = GET_LUCKY[2];

describe('pickTrack', () => {
  it('finds the original among remixes, covers and karaoke versions', () => {
    // As Spotify names it.
    expect(pickTrack({ title: 'Get Lucky (feat. Pharrell Williams & Nile Rodgers)', artist: 'Daft Punk' }, GET_LUCKY)).toBe(ORIGINAL);
    // As a TIDAL page might, without the featured artists.
    expect(pickTrack({ title: 'Get Lucky', artist: 'Daft Punk' }, GET_LUCKY)).toBe(ORIGINAL);
  });

  it('takes a remix when that is what was asked for', () => {
    expect(pickTrack({ title: 'Get Lucky (Daft Punk Remix)', artist: 'Daft Punk' }, GET_LUCKY)).toBe(GET_LUCKY[0]);
  });

  it('finds nothing when only other versions or other artists match', () => {
    const others = GET_LUCKY.filter((t) => t !== ORIGINAL && t !== GET_LUCKY[7]);
    expect(pickTrack({ title: 'Get Lucky', artist: 'Daft Punk' }, others)).toBeNull();
    expect(pickTrack({ title: 'Get Lucky', artist: 'Daft Punk' }, [{ title: 'Get Lucky', subtitle: 'Patty Griffin' }])).toBeNull();
    expect(pickTrack({ title: 'Lose Yourself to Dance', artist: 'Daft Punk' }, GET_LUCKY)).toBeNull();
  });

  it('matches songs copied into the library by their tags', () => {
    const tracks = [
      { title: 'Morning Ferry', subtitle: 'Some Cover Band' },
      { title: 'Morning Ferry', subtitle: 'Harbor Lights' },
    ];
    expect(pickTrack({ title: 'Morning Ferry', artist: 'Harbor Lights' }, tracks)).toBe(tracks[1]);
    expect(pickTrack({ title: 'Morning Ferry', artist: null }, tracks)).toBe(tracks[0]);
  });

  it('accepts remasters and Roon’s artist links', () => {
    const tracks = [{ title: 'Heroes (2017 Remaster)', subtitle: '[[123|David Bowie]], Brian Eno' }];
    expect(pickTrack({ title: '"Heroes"', artist: 'David Bowie' }, tracks)).toBe(tracks[0]);
  });
});

describe('title helpers', () => {
  it('splits titles into the name and extras', () => {
    expect(splitTitle('Get Lucky (feat. Pharrell Williams) - Radio Edit')).toEqual({
      core: 'get lucky',
      extras: ['feat pharrell williams', 'radio edit'],
    });
    expect(normalize('Beyoncé & Jay‐Z')).toBe('beyonce and jay-z');
  });

  it('searches with the plain name and the first artist', () => {
    expect(searchTitle('Get Lucky (feat. Pharrell Williams & Nile Rodgers) - Radio Edit')).toBe('Get Lucky');
    expect(primaryArtist('Daft Punk, Pharrell Williams')).toBe('Daft Punk');
    expect(primaryArtist('Simon & Garfunkel')).toBe('Simon');
    expect(stripMarkup('[[13342558|8D Tunes]] / [[3980199|Arcane Novaray]]')).toBe('8D Tunes / Arcane Novaray');
  });
});
