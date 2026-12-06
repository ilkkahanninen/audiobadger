import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb } from './db.ts';
import { NicknameTakenError, Store } from './store.ts';

const OLD = '/Users/me/Library/Application Support/BadgerAudio';
const NEW = '/Users/me/Library/Application Support/AudioBadger';

describe('renaming a guest', () => {
  it('allows a free name or a change of case, and refuses a name someone else has', () => {
    const store = new Store(openDb(':memory:'));
    const ann = store.createUser('ann', 'hash-ann');
    store.createUser('Bob', 'hash-bob');
    store.renameUser(ann.id, 'Ann');
    expect(store.getUser(ann.id)?.nickname).toBe('Ann');
    store.renameUser(ann.id, 'Annie');
    expect(store.getUser(ann.id)?.nickname).toBe('Annie');
    expect(() => store.renameUser(ann.id, 'bob')).toThrow(NicknameTakenError);
    expect(store.getUser(ann.id)?.nickname).toBe('Annie');
  });
});

describe('renaming from Badger Audio', () => {
  it('gives a party still named after the app the new name, and keeps other names', () => {
    for (const [stored, expected] of [
      ['Badger Audio', 'AudioBadger'],
      ['Sauna Night', 'Sauna Night'],
    ]) {
      // A database from before the rename, opened again at startup.
      const path = join(mkdtempSync(join(tmpdir(), 'audiobadger-db-')), 'db.sqlite');
      const before = openDb(path);
      new Store(before).updateSettings({ partyName: stored });
      before.pragma('user_version = 1');
      before.close();
      expect(new Store(openDb(path)).getSettings().partyName).toBe(expected);
    }
  });

  it('points stored files at the moved data directory', () => {
    const store = new Store(openDb(':memory:'));
    const user = store.createUser('alice', 'hash');
    const item = (filePath: string | null) =>
      store.insertItem({
        userId: user.id,
        sourceKind: 'upload',
        sourceRef: `upload:${filePath}`,
        url: null,
        playKind: 'file',
        playRef: null,
        filePath,
        title: 't',
        artist: null,
        artworkUrl: null,
        durationMs: null,
        status: 'played',
        addedAt: 0,
      });
    const moved = item(`${OLD}/uploads/a.mp3`);
    const elsewhere = item(`${OLD}Backup/uploads/b.mp3`);
    const none = item(null);
    store.moveFilePaths(OLD, NEW);
    expect(store.getItem(moved.id)!.filePath).toBe(`${NEW}/uploads/a.mp3`);
    expect(store.getItem(elsewhere.id)!.filePath).toBe(`${OLD}Backup/uploads/b.mp3`);
    expect(store.getItem(none.id)!.filePath).toBeNull();
  });
});
