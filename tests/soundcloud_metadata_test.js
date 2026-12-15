// deno test --allow-read tests/soundcloud_metadata_test.js
// Optional paired check: add --allow-run=python3 and -- --server-root=/path/to/mixesdb.
import vm from 'node:vm';
import assert from 'node:assert/strict';

const root = new URL('../', import.meta.url);
const read = file => Deno.readTextFileSync(new URL(file, root));
const api = read('SoundCloud/api_funcs.v2.js');
const sc = read('SoundCloud/script.user.js');
const tid = read('TrackId.net/script.user.js');
const toolkit = read('shared/toolkit/funcs.v2.js');
const serverRoot = Deno.args.find(value => value.startsWith('--server-root='))?.slice(14);
const sentinel = 'offline-application-bearer-sentinel';
const track = {
    kind: 'track', sharing: 'public', id: 123, title: 'Artist - Radio 123',
    user: { username: 'Artist', permalink_url: 'https://soundcloud.com/artist' },
    permalink_url: 'https://soundcloud.com/artist/mix', duration: 7200000,
    created_at: '2026/10/22 12:00:00 +0000', release_date: null,
    last_modified: '2026/10/22 12:00:00 +0000', downloadable: true,
    artwork_url: 'https://i1.sndcdn.com/artwork-large.jpg',
    description: '01. Artist - First track\n02. Artist - Second track\n03. Artist - Third track',
    purchase_url: 'https://example.test/episode', purchase_title: 'Free download'
};
const bodies = ['1. Artist - First track\n2. Artist - Second track\n3. Artist - Third track'];
const clone = value => JSON.parse(JSON.stringify(value));

// Run the real PHP dispatcher/projection with its existing offline provider adapter when
// checking both repositories together. No server/provider service or network is needed.
function pairedResponse(options, resource) {
    if (!serverRoot) {
        if (options.data.query === 'getScTrackComments') return { bodies };
        if (options.data.query === 'getScPermalink') return { kind: resource.kind, permalink_url: resource.permalink_url };
        return clone(resource);
    }
    const bridge = `import json,sys\nsys.path.insert(0,sys.argv[1])\nfrom tests.test_soundcloud_public_track import SoundcloudPublicTrackTests\nfixture=json.loads(sys.argv[2])\nr=SoundcloudPublicTrackTests().call(**fixture)\nprint(json.dumps(r))`;
    const responses = [{ status: 200, body: JSON.stringify({ ...resource, access_token: sentinel }) }];
    if (options.data.query === 'getScTrackComments') {
        responses.push({ status: 200, body: JSON.stringify({ collection: bodies.map(body => ({ body, access_token: sentinel })), next_href: 'https://attacker.invalid/' }) });
    }
    const command = new Deno.Command('python3', {
        args: ['-B', '-c', bridge, serverRoot, JSON.stringify({ post: options.data, responses })],
        stdout: 'piped', stderr: 'piped'
    }).outputSync();
    assert.ok(command.success, new TextDecoder().decode(command.stderr));
    const result = JSON.parse(new TextDecoder().decode(command.stdout));
    assert.equal(result.status, 200, result.body);
    assert.ok(!result.body.includes(sentinel));
    assert.ok(result.requests.every(request => request.url.startsWith('https://api.soundcloud.com/')));
    return JSON.parse(result.body);
}

function environment() {
    const requests = [], creators = [], tracklists = [], html = [], errors = [], toolkits = [], clicks = new Map();
    const node = selector => ({
        length: 0,
        attr: () => 'mdb-sc-trackExtras',
        is: query => query === '#mdb-sc-trackExtras',
        append(value) { html.push(String(value)); return this; },
        prepend(value) { html.push(String(value)); return this; },
        after(value) { html.push(String(value)); return this; },
        prependTo() { return this; }, insertAfter() { return this; }, addClass() { return this; },
        click(callback) { clicks.set(selector, callback); return this; }
    });
    const $ = value => typeof value === 'object' ? value : node(value);
    $.each = (value, callback) => Object.entries(value).forEach(([key, item]) => callback(key, item));
    $.ajax = options => {
        assert.equal(options.url, 'https://www.mixesdb.com/tools/api/api.php');
        assert.equal(options.type, 'POST');
        assert.equal(options.beforeSend, undefined);
        assert.equal(options.headers, undefined);
        assert.equal(options.data.client_version, '2026.10.25.1');
        assert.ok(!JSON.stringify(options.data).includes(sentinel));
        const request = { options, done: options.success, fail: options.error };
        requests.push(request);
        return {
            done(callback) { request.done = callback; return this; },
            fail(callback) { request.fail = callback; return this; }
        };
    };
    let callback, duration = null, downloads = 0;
    const context = vm.createContext({
        $, URL, console, log() {}, logFunc() {}, logVar() {},
        fetch() { throw new Error('Unexpected external request'); },
        waitForKeyElements(selector, handler) { callback = handler; },
        mdbPageGeneration: 1, mdbIsCurrentPage: generation => generation === context.mdbPageGeneration,
        urlPath: () => 'mix', urlPath_noParams: index => index === 1 ? 'audiostreams' : 'mix',
        getDomain_fromUrlStr: () => 'soundcloud.com',
        getScPlayerUrl: () => 'https://soundcloud.com/artist/mix',
        soundActionFakeButtonClass: 'test-buttons', RUN_sc_button_group: true,
        toolkitDurationGate_resolve: value => { duration = value; },
        toolkitDurationGate_tooShort: () => duration > 0 && duration < 1200000,
        mdbPageCreator_add: options => creators.push(options),
        mdbPageCreator_addTracklist: options => tracklists.push(options),
        mdbPageCreator_addTracklistNotice() {},
        scPurchaseUrl: value => value, scFollowRedirect() {},
        append_artwork_trackExtras() {},
        convertHMS: () => '2:00:00', getFileDetails_forToggle: () => 'file details',
        triggerScDownload: () => { downloads++; },
        textify: value => value, linkify: value => value,
        getToolkit: (...args) => toolkits.push(args),
    });
    vm.runInContext(api + '\n' + read('shared/page_creator/tracklist_detector.js'), context);
    context.addApiErrorNote = reason => errors.push(reason);
    const start = sc.indexOf("waitForKeyElements('.l-listen-wrapper .soundActions .sc-button-group");
    const end = sc.indexOf('/*\n * Re-order added soundActsions buttons', start);
    assert.ok(start > 0 && end > start);
    vm.runInContext(sc.slice(start, end), context);
    const scHandler = callback;
    const tidStart = tid.indexOf('function funcTidPageCreator( playerUrl )');
    const tidEnd = tid.indexOf('/*\n * funcTidPageCreator_youtube', tidStart);
    vm.runInContext(tid.slice(tidStart, tidEnd), context);
    const toolkitStart = toolkit.indexOf('function getToolkit_fromScUrl_api(');
    const toolkitEnd = toolkit.indexOf('/*\n * getToolkit_fromIframe', toolkitStart);
    vm.runInContext(toolkit.slice(toolkitStart, toolkitEnd), context);
    return { context, requests, creators, tracklists, html, errors, toolkits, clicks,
        scHandler: () => scHandler(node('#mdb-sc-trackExtras')),
        duration: () => duration, downloads: () => downloads,
        respond(index = 0, resource = track) {
            const request = requests[index];
            request.done(pairedResponse(request.options, resource));
        } };
}

Deno.test('SoundCloud preserves header, Page Creator, tracklists, buttons and one metadata request', () => {
    const env = environment();
    env.scHandler();
    assert.equal(env.requests.length, 1);
    assert.equal(env.requests[0].options.data.query, 'getScTrack');
    env.respond();
    assert.equal(env.creators.length, 1);
    const creator = env.creators[0];
    for (const [field, expected] of Object.entries({ title: track.title, channel: 'Artist',
        channelUrl: track.user.permalink_url, description: track.description, purchaseUrl: track.purchase_url,
        durationMs: track.duration, createdAt: '2026-10-22', releaseDate: '' })) {
        assert.equal(creator[field], expected, field);
    }
    assert.equal(creator.artworkUrl, 'https://i1.sndcdn.com/artwork-original.jpg');
    assert.equal(typeof creator.followRedirect, 'function');
    assert.equal(env.tracklists[0].description, track.description);
    assert.ok(env.html.some(value => value.includes('mdb-fileInfo')));
    assert.ok(env.html.some(value => value.includes('apiText')));
    assert.ok(env.html.some(value => value.includes('mdb-purchaseLink')));
    env.clicks.get('#mdb-dlInfo')();
    assert.equal(env.downloads(), 1);
    env.scHandler();
    assert.equal(env.requests.length, 1);
});

Deno.test('comments remain optional, body-only, and failure completes the callback', () => {
    const env = environment();
    env.scHandler(); env.respond();
    assert.equal(env.requests.length, 1);
    let result;
    env.tracklists[0].loadComments(value => { result = value; });
    assert.equal(env.requests[1].options.data.query, 'getScTrackComments');
    assert.equal(env.requests[1].options.data.url, 'https://soundcloud.com/artist/mix');
    env.respond(1);
    assert.equal(JSON.stringify(result), JSON.stringify(bodies));
    env.tracklists[0].loadComments(value => { result = value; });
    env.requests[2].fail({ responseText: sentinel });
    assert.equal(JSON.stringify(result), '[]');
});

Deno.test('SPA stale metadata, errors and comments do not update the next track', () => {
    const env = environment();
    env.scHandler(); env.context.mdbPageGeneration++;
    env.respond(); env.requests[0].fail();
    assert.equal(env.creators.length, 0);
    assert.equal(env.errors.length, 0);
    const comment = environment();
    comment.scHandler(); comment.respond();
    let called = false;
    comment.tracklists[0].loadComments(() => { called = true; });
    comment.context.mdbPageGeneration++;
    comment.respond(1);
    assert.equal(called, false);
});

Deno.test('short tracks and provider failure retain toolkit duration decisions', () => {
    const env = environment();
    env.scHandler(); env.respond(0, { ...track, duration: 60000 });
    assert.equal(env.creators.length, 0);
    assert.equal(env.tracklists.length, 0);
    assert.equal(env.duration(), 60000);
    const failure = environment();
    failure.scHandler(); failure.requests[0].fail({ responseText: sentinel });
    assert.equal(failure.duration(), 0);
    assert.equal(failure.errors.length, 1);
});

Deno.test('TrackId.net Page Creator retains SoundCloud fields, tracklist/style sources and SPA guard', () => {
    const env = environment();
    env.context.funcTidPageCreator('https://soundcloud.com/artist/mix'); env.respond();
    const creator = env.creators[0];
    assert.equal(creator.title, track.title);
    assert.equal(creator.channel, 'Artist');
    assert.equal(creator.description, track.description);
    assert.equal(creator.tracklistBox, '#tlEditor #mixesdb-TLbox');
    assert.equal(creator.stylesBox, '#mixesdb-TIDstyles');
    env.context.funcTidPageCreator('https://soundcloud.com/artist/mix');
    env.context.mdbPageGeneration++; env.respond(1);
    assert.equal(env.creators.length, 1);
});

Deno.test('toolkit track, URN, playlist and explicit private-share lookups retain argument ordering', () => {
    const playlist = { kind: 'playlist', sharing: 'public', id: 456,
        permalink_url: 'https://soundcloud.com/artist/sets/radio' };
    for (const [url, resource] of [
        ['https://api.soundcloud.com/tracks/123', track],
        ['https://api.soundcloud.com/tracks/soundcloud:tracks:123', track],
        ['https://api.soundcloud.com/playlists/456', playlist],
        ['https://api.soundcloud.com/tracks/123?secret_token=s-shared123',
            { ...track, sharing: 'private', secret_token: 's-shared123' }]
    ]) {
        const env = environment();
        env.context.getToolkit_fromScUrl_api(url, 'playerUrl', 'detail page', 'wrapper', 'after', 'title', 'link', 3, 'auto', 7);
        assert.equal(env.requests[0].options.data.query, 'getScPermalink');
        assert.equal(env.requests[0].options.data.url, url);
        env.respond(0, resource);
        assert.equal(JSON.stringify(env.toolkits[0]), JSON.stringify([
            resource.permalink_url, 'playerUrl', 'detail page', 'wrapper', 'after', 'title', 'link', 3, '', 'auto', 7
        ]));
    }
});

Deno.test('TrackId toolkit rejects SoundCloud path prefixes and retains exact mirrors', () => {
    const short = 'https://soundcloud.com/benkaczor/ben-kaczor-b2b-ludoviko-at';
    const long = short + '-ruine-basel-261024';
    const timestamp = '2026-12-03T21:32:42Z';
    const page = (pageid, content) => ({
        pageid, title: 'Mix ' + pageid, revisions: [{ timestamp, slots: { main: { content } } }]
    });
    const candidates = [
        page(637796, '{{Player\n |' + long + '\n}}'),
        page(790303, '<!--' + short + '-->\n[' + short + '/?utm_source=test mirror]'),
        page(3, short.replace('soundcloud.com', 'mixcloud.com')),
        page(4, short + '/another-path'),
        page(5, short.replace('https://', 'http://www.') + '#t=0:20'),
    ];

    function lookup(url, pages, indexed = []) {
        const links = [], requests = [];
        const $ = () => ({ length: 1, append() {}, each() {}, addClass() {} });
        $.param = data => new URLSearchParams(data).toString();
        $.ajax = options => {
            requests.push(options);
            assert.equal(options.async, false);
            if (!options.data) {
                assert.equal(new URL(options.url).searchParams.get('url'), url.replace('https://', ''));
                options.success({ mixesdb_player_search: indexed });
            } else if (options.data.generator === 'search') {
                assert.equal(options.data.gsrsearch, 'insource:"' + url.split('/').slice(3).join('/') + '"');
                assert.equal(options.data.rvprop, 'timestamp|content');
                assert.equal(options.data.rvslots, 'main');
                assert.equal(options.data.formatversion, 2);
                options.success({ query: { pages } });
            } else {
                options.success({ query: { search: pages } });
            }
            return { done() {} };
        };
        const globals = read('shared/global.js');
        const context = vm.createContext({
            $, visitDomain: 'trackid.net', log() {}, logVar() {}, logFunc() {}, waitForKeyElements() {},
            window: {}, d: { ready() {} }, mdbTooltip: text => text, array_unique: values => values,
        });
        vm.runInContext(globals.slice(globals.indexOf('function getDomain_fromUrlStr('),
            globals.indexOf('// removeDotsFromUrlSlug')), context);
        vm.runInContext(toolkit, context);
        context.makeMixesdbLink_fromId = (id, title, css, when) => {
            links.push([id, when]);
            return title;
        };
        context.getToolkit(url, 'playerUrl', 'detail page');
        assert.equal(requests.length, indexed.length ? 1 : 2);
        return links;
    }

    assert.deepEqual(lookup(short, candidates.slice(0, 1)), []);
    assert.deepEqual(lookup(short, [page(6, '<!--' + short + '-->')]), [[6, timestamp]]);
    assert.deepEqual(lookup(short, candidates), [[790303, timestamp], [5, timestamp]]);
    assert.deepEqual(lookup(long, candidates), [[637796, timestamp]]);
    const indexed = [{ pageid: 790303, title: 'Basso', timestamp }];
    assert.deepEqual(lookup(short, [], indexed), [[790303, timestamp]]);
    assert.deepEqual(lookup('https://mixcloud.com/artist/some-mix', indexed), [[790303, timestamp]]);
});

Deno.test('locators keep explicit shares, remove tracking and reject duplicate capabilities', () => {
    const env = environment();
    assert.equal(env.context.scMetadataLocator('https://soundcloud.com/artist/mix?utm_source=x&secret_token=s-shared123#comments'),
        'https://soundcloud.com/artist/mix?secret_token=s-shared123');
    assert.equal(env.context.scMetadataLocator('https://soundcloud.com/artist/mix/s-shared123'),
        'https://soundcloud.com/artist/mix/s-shared123');
    assert.equal(env.context.scMetadataLocator('https://soundcloud.com/artist/mix?secret_token=s-one&secret_token=s-two'), '');
    assert.equal(env.context.scMetadataLocator('not a URL'), '');
});

Deno.test('all dependency consumers are versioned and no browser bearer path remains', () => {
    assert.ok(!api.includes('getScAccessToken'));
    for (const source of [api, sc, tid, toolkit]) {
        assert.ok(!source.includes('setRequestHeader( "Authorization"'));
        assert.ok(!source.includes('getScAccessTokenFromApi'));
    }
    const consumers = ['SoundCloud', 'TrackId.net', 'RA', '1001_Tracklists', 'Player_Checker',
        'Mixcloud', 'InternetArchive', 'hearthis.at', 'YouTube', 'MixesDB_Userscripts_Helper'];
    for (const name of consumers) {
        const source = read(name + '/script.user.js');
        const version = source.match(/@version\s+(\d{4}\.\d{2}\.\d{2}\.\d+)/);
        assert.ok(version && version[1].slice(0, 10) >= '2026.10.25');
        assert.ok(source.includes('/shared/toolkit/funcs.v2.js?'));
    }
});

Deno.test('legacy helper bytes and token/comment signatures survive mixed cached versions', async () => {
    const hashes = {
        'SoundCloud/api_funcs.js': 'fc555f0700225f4a2ecf8e5dea28fa885cb72ebbce97821fe75169265c87cffd',
        'shared/toolkit/funcs.js': '4c9246326d282a23e55eeeac749aa9dc0baaff321bd2a551a6e568355b361f38',
    };
    for (const [file, expected] of Object.entries(hashes)) {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(read(file)));
        const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
        assert.equal(actual, expected);
    }
    const requests = [];
    const $ = () => ({});
    $.ajax = options => {
        requests.push(options);
        return {
            fail() { return this; },
            done(callback) { callback(JSON.stringify({access_token: 'legacy-fixture'})); return this; }
        };
    };
    $.each = (items, callback) => Object.entries(items).forEach(([key, item]) => callback(key,item));
    const context = vm.createContext({ $, jQuery: {parseJSON: JSON.parse}, log() {}, logFunc() {}, logVar() {} });
    vm.runInContext(read('SoundCloud/api_funcs.js'), context);
    let token;
    context.getScAccessTokenFromApi(value => { token = value; });
    assert.equal(token, 'legacy-fixture');
    assert.equal(requests[0].data.query, 'getScAccessToken');
    let comments;
    context.getScTrackComments(123, token, value => { comments = value; });
    let authorization;
    requests[1].beforeSend({setRequestHeader(key,value) { authorization = [key,value]; }});
    assert.equal(JSON.stringify(authorization), JSON.stringify(['Authorization', 'OAuth legacy-fixture']));
    requests[1].success({collection:[{body:'old signature still works'}]});
    assert.equal(JSON.stringify(comments), '["old signature still works"]');
});

Deno.test('TrackId keeps the opening unknown but still filters short interior cues', () => {
    const editor = read('shared/tracklist_editor/funcs.js');
    const context = vm.createContext({
        log() {},
        $: { each: (rows, callback) => rows.forEach((row, index) => callback(index, row)) }
    });
    vm.runInContext(editor.slice(editor.indexOf('function make_tlArr(')), context);
    vm.runInContext(read('shared/tracklist_importer/merge_core.js'), context);
    vm.runInContext(tid.slice(tid.indexOf('function tidTimestamp('), tid.indexOf('// mdbTid_totalDurSec')), context);

    // Run the actual cleanup between the two Tracklist Editor API calls.
    const clean = vm.runInContext('(tlApi) => {\n' + tid.slice(tid.indexOf('var tl_arr = make_tlArr( tlApi )'),
        tid.indexOf('// What the notice above the box')) + '\nreturn tl_fixedCues; }', context);
    // PHONONS Podcast 007 starts with 02:07 of unidentified audio, rounded down by the API.
    const first = '# [02] Mr. Cloudy - Therefrom';
    assert.equal(clean('# [00] ?\n' + first), '[00] ?\n[02] Mr. Cloudy - Therefrom');
    assert.equal(clean('# [00] ?\n' + first + '\n# [05] ?\n# [06] Other - Track'),
        '[00] ?\n[02] Mr. Cloudy - Therefrom\n[06] Other - Track');
    assert.equal(clean('[000] ?\n[002] Artist - Track'), '[000] ?\n[002] Artist - Track');
    assert.equal(clean('[000] ?\n...\n[010] Artist - Track'), '[000] ?\n...\n[010] Artist - Track');
    assert.equal(clean('[01] ?\n[02] Artist - Track'), '[02] Artist - Track');
});

Deno.test('TrackId Rie podcast 041 keeps its opening cue and reports the remaining 61 minutes', () => {
    const slug = 'aritmia-podcast-041-rie-rumania';
    const track = {
        id: 6249779, artist: 'Never Alone In A Dark Room', title: 'Lavander (Original Mix)',
        label: 'Microgarden lab.', startTime: '00:00:01.6180000', endTime: '00:08:24.6180000'
    };
    // The second detection pass is empty. The first accounts for 12% of 1:09:45.
    const stream = { slug, duration: '01:09:45.4000000', detectionProcesses: [
        { endDate: '2026-12-07', detectionProcessMusicTracks: [track] },
        { endDate: '2026-12-09', detectionProcessMusicTracks: [] }
    ] };
    const name = 'Never Alone In A Dark Room - Lavander [Microgarden Lab.]';
    const partial = '[00] ' + name + '\n[09] ?\n...';
    let range = '0:00:01 – 0:08:24', duration = '', render, lookup, text, feedback;
    const row = { id: String(track.id), querySelector: selector =>
        selector.startsWith('.time,') ? { textContent: range } : null };
    const rows = { length: 1, 0: row, each: callback => callback.call(row) };
    const node = {
        0: { isConnected: true }, addClass() { return this; }, before() {}, hide() {}, css() {},
        first() { return this; }, text: () => '', parent() { return this; }, closest() { return this; },
        next() { return this; }, attr() { return this; }, data() { return this; },
        val(value) { text = value; return this; }
    };
    const $ = (selector, parent) => {
        if (selector === 'tr' || selector === 'tbody tr') return rows;
        if (parent === row) return { length: 1, text: () => track[selector.slice(1)] };
        return node;
    };
    $.each = (items, callback) => items.forEach((item, i) => callback(i, item));
    const calls = [];
    $.ajax = options => {
        assert.equal(options.url, '/api/public/audiostreams/' + slug);
        lookup = options;
    };
    const context = vm.createContext({
        $, window: {}, ta: '', log() {}, logFunc() {}, logVar() {}, outputTidGenresTextarea() {},
        document: { querySelectorAll: () => [{ parentElement: { children: [{ tagName: 'SPAN', textContent: duration }] } }] },
        location: { pathname: '/audiostreams/' + slug },
        mdbPageGeneration: 1, mdbIsCurrentPage: generation => generation === context.mdbPageGeneration,
        waitForKeyElements(selector, handler) { render = handler; },
        fixTLbox(result) { feedback = result; },
        apiTracklist(input, type) {
            assert.equal(type, 'trackidNet');
            calls.push(input);
            // Recorded trackidNet responses. A lone opening cue is stripped by the editor.
            const first = '[0:00:01] Never Alone In A Dark Room - Lavander [Microgarden lab.]';
            if (input === first || input === name) {
                return { text: name, feedback: { status: 'complete', pass: calls.length } };
            }
            assert.ok(input === first + '\n[0:08:24] ?\n...' ||
                input === first + '\n[00:08:24] ?\n...' || input === partial, input);
            return { text: partial, feedback: { status: 'incomplete', pass: calls.length } };
        }
    });
    const editor = read('shared/tracklist_editor/funcs.js');
    const global = read('shared/global.js');
    vm.runInContext(global.slice(global.indexOf('function durToSec('), global.indexOf('// convertHMS()')), context);
    vm.runInContext(editor.slice(editor.indexOf('const CC_BRACKETS')), context);
    vm.runInContext(read('shared/tracklist_importer/merge_core.js'), context);
    vm.runInContext(tid.slice(tid.indexOf('String.prototype.removeDuplicateNames'), tid.indexOf('function runTrackIdPage(')), context);
    vm.runInContext(tid.slice(tid.indexOf('function tidTimestamp('), tid.indexOf('// The editor and the metadata')), context);

    // With no readable duration the old handler sent a single row to both API passes.
    render(node);
    assert.deepEqual(calls, []);
    lookup.complete({ responseJSON: { result: stream } });
    assert.ok(calls[0].endsWith('\n[0:08:24] ?\n...'));
    assert.equal(calls[1], partial);
    assert.equal(text, partial);
    assert.deepEqual(feedback, { status: 'incomplete', pass: 2 });

    calls.length = 0;
    lookup = null;
    duration = '1:09:45';
    range = '0:00:01 – 1:09:45';
    render(node);
    assert.equal(lookup, null);
    assert.equal(text, name);
    assert.deepEqual(feedback, { status: 'complete', pass: 2 });

    // Missing end in the grid. Recover the matching identification, including
    // fractional seconds, even though a subsequent detection pass was empty.
    calls.length = 0;
    range = '0:00:01';
    render(node);
    lookup.complete({ responseJSON: { result: stream } });
    assert.ok(calls[0].endsWith('\n[00:08:24] ?\n...'));
    assert.equal(text, partial);

    // No invented end if the request fails, and no render after SPA navigation.
    calls.length = 0;
    render(node);
    lookup.complete({});
    assert.equal(text, name);
    assert.deepEqual(feedback, { status: 'complete', pass: 2 });
    calls.length = 0;
    render(node);
    context.mdbPageGeneration++;
    lookup.complete({ responseJSON: { result: stream } });
    assert.deepEqual(calls, []);
});
