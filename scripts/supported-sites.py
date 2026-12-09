"""Makes packages/shared/src/supported-sites.ts: the sites yt-dlp has its own extractor for, by domain.

    git clone --depth 1 https://github.com/yt-dlp/yt-dlp /tmp/yt-dlp
    python3 -I scripts/supported-sites.py /tmp/yt-dlp > packages/shared/src/supported-sites.ts

yt-dlp's source is read as data (Python's ast and regex parsers), never imported or run. For each
extractor that yt-dlp registers and marks as working, the domains come from its URL pattern and
its test URLs. Left out:
- adult sites: an extractor whose test videos are all 18+ leaves out its whole file; others are in
  EXCLUDED by hand, so review the list printed to stderr when updating
- sites yt-dlp itself refuses
- shorteners and redirectors, which lead anywhere (REDIRECTORS, EXCEPT_HOSTS)
"""
import ast
import json
import os
import re
import sys
from urllib.parse import urlparse

import re._parser as sre
from re._constants import (ANY, ASSERT, ASSERT_NOT, AT, ATOMIC_GROUP, BRANCH, GROUPREF_EXISTS, IN, LITERAL,
                           MAX_REPEAT, MIN_REPEAT, NOT_LITERAL, POSSESSIVE_REPEAT, SUBPATTERN)

# Extractor files (yt_dlp/extractor/<name>.py) left out, besides adult ones found by their tests.
EXCLUDED = {
    # Adult, but not all test videos are marked 18+.
    'cammodels', 'manyvids', 'pornhub', 'pr0gramm', 'scrolller', 'soundgasm',
    # Graphic combat footage.
    'funker530',
    # Sites yt-dlp refuses (DRM, piracy).
    'unsupported',
    # They pass on any address: allowing them would allow everything.
    'commonmistakes', 'commonprotocols', 'embedly', 'genericembeds', 'hrefli', 'testurl',
}
# An extractor's test videos are all 18+, but the site isn't an adult site.
NOT_ADULT = {'goodgame', 'yandexvideo'}
# Extractors named like these pass on whatever address a link leads to, so their domains aren't taken.
REDIRECTORS = re.compile(r'Shortener|Redirect')
# Refused even under an allowed domain: they lead anywhere.
EXCEPT_HOSTS = {
    't.co', 'tun.in', 'href.li', 'redirect.invidious.io', 'consent.youtube.com', 'l.facebook.com', 'lm.facebook.com',
}

# Names shown for well-known sites ("Mixcloud link"); other sites show their domain.
NAMES = {
    'youtube.com': 'YouTube', 'youtu.be': 'YouTube', 'music.youtube.com': 'YouTube Music',
    'soundcloud.com': 'SoundCloud', 'bandcamp.com': 'Bandcamp', 'mixcloud.com': 'Mixcloud', 'vimeo.com': 'Vimeo',
    'dailymotion.com': 'Dailymotion', 'dai.ly': 'Dailymotion', 'twitch.tv': 'Twitch', 'audiomack.com': 'Audiomack',
    'audius.co': 'Audius', 'hearthis.at': 'hearthis.at', 'jamendo.com': 'Jamendo', 'last.fm': 'Last.fm',
    'beatport.com': 'Beatport', 'nts.live': 'NTS', 'rinse.fm': 'Rinse FM', 'mixlr.com': 'Mixlr',
    'bandlab.com': 'BandLab', 'reverbnation.com': 'ReverbNation', 'hypem.com': 'Hype Machine',
    'monstercat.com': 'Monstercat', 'musescore.com': 'MuseScore', 'freesound.org': 'Freesound', 'vevo.com': 'Vevo',
    'discogs.com': 'Discogs', 'genius.com': 'Genius', 'app.idagio.com': 'IDAGIO', 'medici.tv': 'medici.tv',
    'digitalconcerthall.com': 'Digital Concert Hall', 'q-dance.com': 'Q-dance', 'myspace.com': 'Myspace',
    'music.yandex.ru': 'Yandex Music', 'music.yandex.com': 'Yandex Music', 'jiosaavn.com': 'JioSaavn',
    'music.163.com': 'NetEase Cloud Music', 'y.qq.com': 'QQ Music', 'zingmp3.vn': 'Zing MP3',
    'podcasts.apple.com': 'Apple Podcasts', 'acast.com': 'Acast', 'spreaker.com': 'Spreaker', 'player.fm': 'Player FM',
    'tunein.com': 'TuneIn', 'iheart.com': 'iHeartRadio', 'globalplayer.com': 'Global Player', 'npr.org': 'NPR',
    'tiktok.com': 'TikTok', 'instagram.com': 'Instagram', 'facebook.com': 'Facebook', 'x.com': 'X',
    'twitter.com': 'X', 'reddit.com': 'Reddit', 'bsky.app': 'Bluesky', 'tumblr.com': 'Tumblr', 't.me': 'Telegram',
    'snapchat.com': 'Snapchat', 'pinterest.com': 'Pinterest', 'linkedin.com': 'LinkedIn', 'imgur.com': 'Imgur',
    'patreon.com': 'Patreon', 'substack.com': 'Substack', 'streamable.com': 'Streamable', 'rumble.com': 'Rumble',
    'kick.com': 'Kick', 'odysee.com': 'Odysee', 'newgrounds.com': 'Newgrounds', 'nebula.tv': 'Nebula',
    'archive.org': 'Internet Archive', 'dropbox.com': 'Dropbox', 'drive.google.com': 'Google Drive', 'ted.com': 'TED',
    'vk.com': 'VK', 'ok.ru': 'OK', 'bilibili.com': 'Bilibili', 'nicovideo.jp': 'Niconico', 'weibo.com': 'Weibo',
    'redbull.com': 'Red Bull', 'bbc.co.uk': 'BBC', 'bbc.com': 'BBC', 'areena.yle.fi': 'Yle Areena',
    'svtplay.se': 'SVT Play', 'nrk.no': 'NRK', 'dr.dk': 'DR', 'arte.tv': 'ARTE', 'ardaudiothek.de': 'ARD Audiothek',
    'ardmediathek.de': 'ARD Mediathek', 'zdf.de': 'ZDF', 'raiplay.it': 'RaiPlay', 'raiplaysound.it': 'RaiPlay Sound',
    'nhk.or.jp': 'NHK', 'cbc.ca': 'CBC', 'cnn.com': 'CNN', 'srf.ch': 'SRF', 'npo.nl': 'NPO',
}

ROOT = os.path.join(sys.argv[1], 'yt_dlp', 'extractor')


# ---------- reading the extractors' source ----------

def const_str(node, env):
    """The string a node makes from constants, known names, +, % and f-strings; None otherwise."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.Name) and node.id in env:
        return env[node.id]
    if isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.attr in env:
        return env[node.attr]
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        a, b = const_str(node.left, env), const_str(node.right, env)
        return a + b if a is not None and b is not None else None
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mod):
        fmt, r = const_str(node.left, env), node.right
        if fmt is None:
            return None
        try:
            if isinstance(r, ast.Dict):
                keys = [k.value if isinstance(k, ast.Constant) else None for k in r.keys]
                vals = [const_str(v, env) for v in r.values]
                return None if None in keys or None in vals else fmt % dict(zip(keys, vals))
            args = [const_str(e, env) for e in r.elts] if isinstance(r, ast.Tuple) else [const_str(r, env)]
            return None if None in args else fmt % tuple(args)
        except (TypeError, ValueError, KeyError):
            return None
    if isinstance(node, ast.JoinedStr):
        parts = []
        for v in node.values:
            s = v.value if isinstance(v, ast.Constant) else const_str(v.value, env) if isinstance(v, ast.FormattedValue) else None
            if s is None:
                return None
            parts.append(s)
        return ''.join(parts)
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == 'join' and node.args:
        sep, arg = const_str(node.func.value, env), node.args[0]
        if sep is not None and isinstance(arg, (ast.List, ast.Tuple)):
            items = [const_str(e, env) for e in arg.elts]
            if None not in items:
                return sep.join(items)
    return None


def read_tests(node):
    """Test URLs, and how many tests have results and how many of those are 18+."""
    tests = node.elts if isinstance(node, (ast.List, ast.Tuple)) else [node]
    urls, n_info, n_adult = [], 0, 0
    for t in tests:
        if not isinstance(t, ast.Dict):
            continue
        keys = {k.value: v for k, v in zip(t.keys, t.values) if isinstance(k, ast.Constant)}
        u = keys.get('url')
        if isinstance(u, ast.Constant) and isinstance(u.value, str):
            urls.append(u.value)
        if 'info_dict' in keys or 'playlist' in keys:
            n_info += 1
            n_adult += any(
                isinstance(k, ast.Constant) and k.value == 'age_limit' and isinstance(v, ast.Constant) and v.value == 18
                for d in ast.walk(t) if isinstance(d, ast.Dict) for k, v in zip(d.keys, d.values))
    return urls, n_info, n_adult


def registered_extractors():
    tree = ast.parse(open(os.path.join(ROOT, '_extractors.py'), encoding='utf-8').read())
    return {a.asname or a.name for n in ast.walk(tree) if isinstance(n, ast.ImportFrom) for a in n.names}


def read_extractors():
    """Every extractor class: its file (the package, for packages like youtube/) and what it says."""
    skip = {'_extractors.py', 'extractors.py', 'common.py', '__init__.py', 'lazy_extractors.py'}
    paths = sorted(
        os.path.relpath(os.path.join(d, n), ROOT)
        for d, _, names in os.walk(ROOT) for n in names
        if n.endswith('.py') and n not in skip and (d != ROOT or not n.startswith('_')))
    found = []
    for path in paths:
        tree = ast.parse(open(os.path.join(ROOT, path), encoding='utf-8').read())
        env = {}
        for node in tree.body:
            if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                s = const_str(node.value, env)
                if s is not None:
                    env[node.targets[0].id] = s
        classes = {}
        for node in tree.body:
            if not isinstance(node, ast.ClassDef):
                continue
            cenv = dict(env)
            ie = {'file': path.split(os.sep)[0].removesuffix('.py'), 'cls': node.name, 'patterns': [],
                  'working': True, 'enabled': True, 'search': False, 'urls': [], 'n_info': 0, 'n_adult': 0}
            for b in (b.id for b in node.bases if isinstance(b, ast.Name)):
                if b in classes:
                    cenv.update(classes[b][0])
                    for k in ('patterns', 'working', 'enabled', 'search'):
                        ie[k] = classes[b][1][k]
            for st in node.body:
                if not isinstance(st, (ast.Assign, ast.AnnAssign)) or st.value is None:
                    continue
                target = st.targets[0] if isinstance(st, ast.Assign) else st.target
                if not isinstance(target, ast.Name):
                    continue
                name, value = target.id, st.value
                s = const_str(value, cenv)
                if s is not None:
                    cenv[name] = s
                if name == '_VALID_URL':
                    if isinstance(value, (ast.Tuple, ast.List)):
                        ie['patterns'] = [p for p in (const_str(e, cenv) for e in value.elts) if p]
                    else:
                        ie['patterns'] = [s] if s else []
                elif name == '_WORKING' and isinstance(value, ast.Constant):
                    ie['working'] = bool(value.value)
                elif name == '_ENABLED' and isinstance(value, ast.Constant):
                    ie['enabled'] = bool(value.value)
                elif name == '_SEARCH_KEY':
                    ie['search'] = True
                elif name in ('_TESTS', '_TEST'):
                    urls, n_info, n_adult = read_tests(value)
                    ie['urls'] += urls
                    ie['n_info'] += n_info
                    ie['n_adult'] += n_adult
            classes[node.name] = (cenv, ie)
            found.append(ie)
    return found


# ---------- domains from URL patterns ----------

WILD = '\x01'
CAP = 5000


class TooBig(Exception):
    pass


def expand_node(op, av):
    """The strings a regex node can match, with WILD for anything open-ended."""
    if op == LITERAL:
        return [chr(av)]
    if op in (NOT_LITERAL, ANY):
        return [WILD]
    if op == IN:
        chars = [chr(v) for o, v in av if o == LITERAL]
        return chars if len(chars) == len(av) and len(chars) <= 4 else [WILD]
    if op in (MAX_REPEAT, MIN_REPEAT, POSSESSIVE_REPEAT):
        lo, hi, item = av
        return ([''] if lo == 0 else []) + (expand_seq(list(item)) if hi == 1 else [WILD])
    if op == BRANCH:
        out = []
        for alt in av[1]:
            out += expand_seq(list(alt))
            if len(out) > CAP:
                raise TooBig()
        return out
    if op == SUBPATTERN:
        return expand_seq(list(av[3]))
    if op == ATOMIC_GROUP:
        return expand_seq(list(av))
    if op in (AT, ASSERT, ASSERT_NOT):
        return ['']
    if op == GROUPREF_EXISTS:
        return expand_seq(list(av[1])) + (expand_seq(list(av[2])) if av[2] else [''])
    return [WILD]


def host_of(s):
    """The host of a matched string once it's complete (a /, ? or # follows it), else None."""
    i = s.find('//')
    if i < 0:
        return None
    rest = s[i + 2:]
    m = re.search(r'[/?#]', rest)
    return rest[:m.start()] if m else None


def expand_seq(items, top=False):
    """Strings a sequence of nodes can match; at the top, each only until its host is complete."""
    partial, done = [''], []
    for op, av in items:
        exps, nxt = expand_node(op, av), []
        for p in partial:
            for e in exps:
                s = p + e
                (done if top and host_of(s) is not None else nxt).append(s)
                if len(nxt) + len(done) > CAP:
                    raise TooBig()
        partial = nxt
        if top and not partial:
            break
    return done + partial if top else partial


def pattern_hosts(pattern):
    try:
        strings = expand_seq(list(sre.parse(pattern)), top=True)
    except (TooBig, RecursionError, re.error, TypeError, ValueError):
        return set()
    hosts = set()
    for s in strings:
        h = host_of(s)
        if h is None and '//' in s:  # the pattern ends with the host
            h = s[s.find('//') + 2:]
        if h is not None:
            hosts.add(h.split(':')[0].lower())
    return hosts


MULTI_SUFFIX = re.compile(r'^(co|com|net|org|gov|ac|edu|ne|or|go|gob|nic|mil|info|biz|web|in)\.[a-z]{2}$')
MOBILE_OR_WWW = re.compile(r'^(?:www\d*|ww\d|m|mobile)\.')


def domain_of(host):
    """The domain to allow (with its subdomains); None for hosts with wildcards and for non-domains."""
    host = re.sub(r'^(?:[^.]*\x01[^.]*\.)+', '', host)  # any subdomain: allow the domain
    if WILD in host or not re.fullmatch(r'[a-z0-9.-]+', host) or '..' in host:
        return None
    host = host.strip('.')
    while MOBILE_OR_WWW.match(host) and host.count('.') >= 2:
        host = MOBILE_OR_WWW.sub('', host, count=1)
    labels = host.split('.')
    if len(labels) < 2 or labels[-1] == 'onion' or not re.fullmatch(r'[a-z]{2,}|xn--[a-z0-9-]+', labels[-1]):
        return None
    if MULTI_SUFFIX.match(host) or host in ('example.com', 'example.org', 'localhost'):
        return None
    return host


# ---------- the list ----------

def main():
    registered = registered_extractors()
    files = {}
    for ie in read_extractors():
        if ie['cls'] not in registered or ie['cls'] == 'GenericIE':
            continue
        f = files.setdefault(ie['file'], {'domains': set(), 'adult': False})
        f['adult'] |= ie['n_info'] > 0 and ie['n_adult'] == ie['n_info']
        if not (ie['working'] and ie['enabled']) or ie['search'] or REDIRECTORS.search(ie['cls']):
            continue
        hosts = set().union(*(pattern_hosts(p) for p in ie['patterns']))
        for u in ie['urls']:
            try:
                hosts.add((urlparse(u).hostname or '').lower())
            except ValueError:
                pass
        f['domains'] |= {d for d in map(domain_of, hosts) if d}

    left_out = {file for file, f in files.items() if file in EXCLUDED or (f['adult'] and file not in NOT_ADULT)}
    print('left out:', ' '.join(sorted(left_out)), file=sys.stderr)
    # A domain of a site left out stays out, even if another extractor's tests mention it.
    banned = {d for file in left_out for d in files[file]['domains']}

    def under(d, domains):
        return any(d.endswith('.' + p) for p in domains)

    allowed = {d for file, f in files.items() if file not in left_out for d in f['domains']
               if d not in banned and not under(d, banned) and d not in EXCEPT_HOSTS}
    # Subdomains are allowed with their domain; named ones are kept for their name.
    kept = {d for d in allowed if d in NAMES or not under(d, allowed)}
    missing = sorted(d for d in NAMES if d not in allowed)
    if missing:
        sys.exit(f'Named, but not supported: {missing}')
    excepted = sorted(h for h in EXCEPT_HOSTS if under(h, allowed))

    by_name = {}
    for d in sorted(kept):
        by_name.setdefault(NAMES.get(d, ''), []).append(d)
    lines = [f"{name}|{' '.join(ds)}" for name, ds in sorted(by_name.items(), key=lambda s: (s[0] == '', s[0].lower()))]
    lines.append(f"!|{' '.join(excepted)}")
    version = re.search(r"__version__ = '([^']+)'", open(os.path.join(sys.argv[1], 'yt_dlp', 'version.py')).read())
    print(f"""// Made by scripts/supported-sites.py from yt-dlp {version.group(1) if version else '?'}: don't edit by hand.
// {len(kept)} domains; adult sites and sites yt-dlp refuses are left out.

/**
 * The sites yt-dlp has its own extractor for. Each line: a name, then domains, each including its
 * subdomains. Sites without a name show their domain. Hosts on the line named "!" are refused.
 */
export const SUPPORTED_SITES =
  {json.dumps(chr(10).join(lines))};""")


main()
