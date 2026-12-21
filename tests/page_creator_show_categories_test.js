import vm from 'node:vm';
import assert from 'node:assert/strict';

const dir = new URL('../shared/page_creator/', import.meta.url);
const source = ['title_definitions.js', 'title_builder.js', 'page_creator.js']
    .map(file => Deno.readTextFileSync(new URL(file, dir))).join('\n');

function editor() {
    const noop = () => {};
    const context = vm.createContext({
        window: {}, document: {}, log: noop, logFunc: noop, logVar: noop,
        $: () => ({ on: noop })
    });
    vm.runInContext(source, context);
    return context;
}

Deno.test('Keep the Monument Podcast title and file the numbered episode under Monument', () => {
    const pc = editor();
    const channel = 'MONUMENT';
    const expected = '2026-11-19 - Audrey Danza - Monument Podcast 545';
    const known = pc.mdbTitle_categoryCache;
    const key = pc.mdbTitle_normalizeCompare;

    function checkDraft(source) {
        const { title } = pc.buildMixesdbTitle(source, channel, '2026-11-19', '', known);
        assert.equal(title, expected, source);
        const read = pc.mdbTitle_titleCategories(title);
        assert.deepEqual(Array.from(read.artists), ['Audrey Danza']);
        assert.deepEqual(Array.from(pc.mdbPageCreator_entityLookupNames(title, read)), ['Monument']);
        assert.deepEqual(Array.from(pc.mdbPageCreator_entityCategoriesFor(title, read), entry => entry.name), ['Monument']);
    }

    checkDraft('MNMT 545 : Audrey Danza');
    known[key('Monument')] = 'podcast';
    pc.mdbTitle_channelUrlShows[key(channel)] = { show: 'Monument', type: 'podcast' };
    for (const source of ['MNMT 545 : Audrey Danza', 'Monument #545 - Audrey Danza',
        'Audrey Danza - Monument 545', 'Monument Podcast 545 - Audrey Danza']) {
        checkDraft(source);
    }

    const info = pc.mdbPageCreator_recentAnalysisFor(expected);
    assert.equal(info.catTitle, 'Monument');
    info.entry = { titles: [
        '2026-12-17 - Anastasia Kristensen - Monument 549',
        '2026-12-10 - Piante Vive - Monument 548',
        '2026-12-03 - Setaoc Mass - Monument 547',
        '2026-11-26 - Sabla - Monument 546',
        '2026-11-19 - Audrey Danza - Monument 545'
    ] };
    assert.equal(pc.mdbPageCreator_refineTitleFromRecent(expected, info).title, expected);
});

Deno.test('Only a numbered Monument series credit identifies the podcast', () => {
    const pc = editor();
    const build = (text, channel = 'MONUMENT') => pc.buildMixesdbTitle(text, channel, '2026-11-19').title;
    assert.equal(build('The Monument Ensemble - MNMT 025'), '2026-11-19 - The Monument Ensemble - Monument Podcast 025');
    assert.equal(build('Monument Festival 2026 : Audrey Danza'), '2026 - Audrey Danza @ Monument Festival');
    assert.doesNotMatch(build('MNMT Recordings 545 - Audrey Danza'), /Monument Podcast/);
    assert.doesNotMatch(build('Monument 2026 - Audrey Danza'), /Monument Podcast/);
    assert.doesNotMatch(build('Monument 545 - Audrey Danza', 'Other Channel'), /Monument Podcast/);
    assert.doesNotMatch(build('Monument - The Party Life 282', 'DJ Fuel'), /Monument Podcast/);
});

Deno.test('File a repeated podcast episode under the guest and series before and after wiki lookups', () => {
    const pc = editor();
    const channel = 'Deraout | Medellín Techno';
    const show = 'Medellin Techno Podcast';
    const source = 'MTP 286 - Medellin Techno Podcast Episodio 286 - Pirick Aydon';
    const known = pc.mdbTitle_categoryCache;
    known[pc.mdbTitle_normalizeCompare('Deraout')] = 'artist';

    function checkDraft() {
        const { title } = pc.buildMixesdbTitle(source, channel, '2025-09-22', '', known);
        assert.equal(title, '2025-09-22 - Pirick Aydon - Medellin Techno Podcast 286');
        const read = pc.mdbTitle_titleCategories(title);
        assert.deepEqual(Array.from(read.artists), ['Pirick Aydon']);
        assert.deepEqual(Array.from(pc.mdbPageCreator_entityCategoriesFor(title, read), entry => entry.name), [show]);
    }

    checkDraft();
    known[pc.mdbTitle_normalizeCompare('Pirick Aydon')] = 'artist';
    known[pc.mdbTitle_normalizeCompare(show)] = 'podcast';
    pc.mdbTitle_channelUrlShows[pc.mdbTitle_normalizeCompare(channel)] = { show, type: 'podcast' };
    checkDraft();
});

Deno.test('Keep ambiguous podcast credits out of the repeated episode rule', () => {
    const pc = editor();
    const episode = 'Medellin Techno Podcast Episodio 286';
    for (const fields of [
        ['MTX 286', episode, 'Pirick Aydon'],
        ['MTP 287', episode, 'Pirick Aydon'],
        ['MTP 2025', 'Medellin Techno Podcast Episodio 2025', 'Pirick Aydon'],
        ['MTP 286', episode, '???'],
        ['MTP 286', episode, 'Part 2'],
        ['MTP 286', episode]
    ]) {
        assert.equal(pc.mdbTitle_repeatedPodcastEpisode(fields), null, fields.join(' - '));
    }
});

for (const [show, station, type] of [
    ['The 1UP Show', 'Mode London', 'radio'],
    ['The Black Wine Club Show', 'Rinse FM', 'internetradio']
]) {
    Deno.test('File ' + show + ' under its show after lookups settle', () => {
        const pc = editor();
        const entity = show + ', ' + station;
        const title = '2023-08-28 - Artist - ' + entity;
        const read = pc.mdbTitle_titleCategories(title);
        const filing = () => Array.from(pc.mdbPageCreator_entityCategoriesFor(title, read), entry => entry.name);
        assert.deepEqual(Array.from(pc.mdbPageCreator_entityLookupNames(title, read)), [entity, show, station]);
        pc.mdbTitle_categoryCache[pc.mdbTitle_normalizeCompare(show)] = 'show';
        pc.mdbTitle_categoryCache[pc.mdbTitle_normalizeCompare(station)] = type;
        const request = pc.mdbTitle_lookupLogEntry(entity);
        request.pending = true;
        assert.deepEqual(filing(), [entity]);
        pc.mdbTitle_lookupLogSettle([entity], true);
        assert.deepEqual(filing(), [entity]);
        pc.mdbTitle_lookupLogSettle([entity], false);
        assert.deepEqual(filing(), [show]);
        assert.equal(pc.mdbPageCreator_entityCategoryFor('2000 - DJ Flight - ' + station, station), station);
        pc.mdbTitle_categoryCache[pc.mdbTitle_normalizeCompare(entity)] = 'show';
        assert.deepEqual(filing(), [entity]);
        delete pc.mdbTitle_categoryCache[pc.mdbTitle_normalizeCompare(entity)];
        pc.mdbTitle_categoryCache[pc.mdbTitle_normalizeCompare(station)] = 'venue';
        assert.deepEqual(filing(), [entity]);
    });
}

