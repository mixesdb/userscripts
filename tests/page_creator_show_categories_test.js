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

