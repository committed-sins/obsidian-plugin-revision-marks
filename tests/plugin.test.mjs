import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext, runInThisContext } from 'node:vm';
import { normalizeSettings } from '../src/settings.mjs';

// Exercise the actual bundled, top-level Obsidian classes. Keep the host realm
// so strict assertions compare ordinary objects without cross-realm prototypes.
function loadPlugin(api)
{
    const module = { exports: {} };
    const source = readFileSync(new URL('../dist/main.js', import.meta.url), 'utf8');
    const initialize = runInThisContext(
        '(function(require, module, exports) {\n' + source + '\n})',
    );
    initialize(
        (name) =>
        {
            if (name === 'obsidian') return api;
            if (name === '@codemirror/view') return { EditorView: {} };
            throw new Error('Unexpected runtime dependency: ' + name);
        },
        module,
        module.exports,
    );
    return module.exports.default;
}

function fixture(data = {})
{
    const events = [],
        notices = [],
        commands = [],
        tabs = [];
    let ready;
    class Plugin
    {
        app = {
            workspace: {
                onLayoutReady: (callback) =>
                {
                    ready = callback;
                },
                getActiveFile: () => ({ path: 'notes/Example.md' }),
            },
        };
        async loadData()
        {
            return data;
        }
        async saveData(value)
        {
            events.push(['save-settings', value]);
        }
        addCommand(command)
        {
            commands.push(command);
        }
        addSettingTab(tab)
        {
            tabs.push(tab);
        }
    }
    const api = {
        Plugin,
        PluginSettingTab: class
        {
            constructor(app, plugin)
            {
                this.app = app;
                this.plugin = plugin;
            }
        },
        Notice: class
        {
            constructor(message)
            {
                notices.push(message);
            }
        },
        moment: () => ({ format: (pattern) => pattern }),
    };
    const start = (app, runtimeApi) =>
    {
        events.push(['start', runtimeApi]);
        return {
            stop: async () =>
            {
                events.push(['stop']);
            },
            complete: (path) =>
            {
                events.push(['complete', path]);
                return { updated: 2, pending: ['notes/Waiting.md'] };
            },
            pendingPaths: () => [],
        };
    };
    const PluginClass = loadPlugin(api);
    const plugin = new PluginClass();
    plugin.createRuntime = (options) => start(plugin.app, options);
    return {
        plugin,
        api,
        tabs,
        events,
        notices,
        commands,
        ready: async () =>
        {
            ready();
            await plugin.restartQueue;
        },
    };
}

test('standalone lifecycle waits for layout, supplies its own owner, and completes through commands', async () =>
{
    const f = fixture();
    await f.plugin.onload();
    assert.equal(f.events.length, 0);
    await f.ready();
    assert.equal(f.events[0][0], 'start');
    assert.equal(f.events[0][1].owner, f.plugin);
    assert.equal(f.events[0][1].externalChanges, 'while-open');
    assert.equal(f.events[0][1].initialRevision, 0);
    assert.equal(f.events[0][1].countRenames, true);
    assert.equal(f.events[0][1].countLinkUpdates, false);
    assert.deepEqual(f.events[0][1].excludedFolders, []);
    assert.deepEqual(f.events[0][1].properties, {
        created: 'created',
        updated: 'updated',
        revision: 'revision',
    });
    const current = f.commands.find((command) => command.id === 'complete-current-session');
    assert.equal(current.checkCallback(true), true);
    assert.equal(f.events.length, 1);
    current.checkCallback(false);
    assert.deepEqual(f.events.at(-1), ['complete', 'notes/Example.md']);
    await f.commands.find((command) => command.id === 'complete-all-sessions').callback();
    assert.deepEqual(f.events.at(-1), ['complete', undefined]);
    assert.match(f.notices.at(-1), /2 updated .* 1 pending\nnotes\/Waiting.md/);
    await f.plugin.onunload();
    assert.deepEqual(f.events.at(-1), ['stop']);
});

test('settings apply completes the old runtime before saving and starting the new rules', async () =>
{
    const f = fixture();
    await f.plugin.onload();
    await f.ready();
    await f.plugin.applySettings({
        excludedFolders: ['private'],
        properties: { created: 'born', updated: 'touched', revision: 'updated_revision' },
    });
    assert.deepEqual(
        f.events.map((event) => event[0]),
        ['start', 'complete', 'stop', 'save-settings', 'start'],
    );
    assert.deepEqual(f.events.at(-1)[1].excludedFolders, ['private']);
    assert.deepEqual(f.events.at(-1)[1].properties, {
        created: 'born',
        updated: 'touched',
        revision: 'updated_revision',
    });
    await f.plugin.onunload();
});

test('loading an existing personal exclusion list preserves it without rewriting settings', async () =>
{
    const saved = ['archives', 'scripts', 'libraries', 'templates', 'inbound'];
    const f = fixture({ excludedFolders: saved });
    await f.plugin.onload();
    await f.ready();
    assert.deepEqual(f.plugin.settings.excludedFolders, saved);
    assert.deepEqual(f.events[0][1].excludedFolders, saved);
    assert.equal(f.events.some(event => event[0] === 'save-settings'), false);
    await f.plugin.onunload();
});

test('unloading before layout does not start a late writer', async () =>
{
    const f = fixture();
    await f.plugin.onload();
    await f.plugin.onunload();
    await f.ready();
    assert.equal(f.events.length, 0);
});

test('unload invalidates the runtime synchronously before awaiting restart work', async () =>
{
    const f = fixture();
    await f.plugin.onload();
    await f.ready();
    let release;
    f.plugin.restartQueue = new Promise((resolve) =>
    {
        release = resolve;
    });
    const unloading = f.plugin.onunload();
    assert.deepEqual(f.events.at(-1), ['stop']);
    assert.equal(f.plugin.runtime, null);
    release();
    await unloading;
});

test('invalid settings fail without starting or overwriting recovery state', async () =>
{
    const f = fixture({ excludedFolders: ['../other-vault'] });
    await assert.rejects(f.plugin.onload(), /vault-relative paths/);
    assert.equal(f.events.length, 0);
    assert.equal(f.notices.length, 1);
    assert.deepEqual(normalizeSettings({ excludedFolders: [] }).excludedFolders, []);
    assert.deepEqual(normalizeSettings().properties, {
        created: 'created',
        updated: 'updated',
        revision: 'revision',
    });
    assert.equal(normalizeSettings().revisionMode, 'counter');
    assert.equal(normalizeSettings().countRenames, true);
    assert.equal(normalizeSettings().countLinkUpdates, false);
    assert.equal(normalizeSettings().initialRevision, 0);
    for (const initialRevision of [0, 10000])
        assert.equal(normalizeSettings({ initialRevision }).initialRevision, initialRevision);
    for (const initialRevision of [-1, 0.5, NaN, '0', Number.MAX_SAFE_INTEGER])
        assert.throws(() => normalizeSettings({ initialRevision }), /Initial revision/);
    assert.throws(() => normalizeSettings({ countLinkUpdates: 'false' }), /boolean/);
    assert.equal(normalizeSettings({ countRenames: true }).countRenames, true);
    assert.throws(() => normalizeSettings({ countRenames: 'true' }), /boolean/);
    assert.equal(normalizeSettings({ revisionMode: 'off' }).revisionMode, 'off');
    assert.throws(() => normalizeSettings({ revisionMode: 'semver' }), /Revision mode/);
    assert.throws(() => normalizeSettings({ properties: { created: '' } }), /non-empty/);
    assert.throws(
        () => normalizeSettings({ properties: { created: 'same', updated: 'same' } }),
        /distinct/,
    );
    assert.throws(() => normalizeSettings({ properties: { revision: '__proto__' } }), /non-empty/);
});

test('declarative settings validate inputs and apply one draft on close', async () =>
{
    const f = fixture();
    await f.plugin.onload();
    await f.ready();
    const tab = f.tabs[0];
    const groups = tab.getSettingDefinitions();
    const items = groups.flatMap(group => group.items);
    const controls = new Map(
        items.filter(item => item.control).map(item => [item.control.key, item.control]),
    );
    const sections = [
        ['Editing sessions', 'created'],
        ['Revision tracking', 'revisionMode'],
        ['File changes and sync', 'externalChanges'],
    ];
    assert.equal(groups.length, sections.length);
    for (const [index, [heading, key]] of sections.entries()) {
        const group = groups[index];
        assert.equal(group.heading, heading);
        const [description, firstSetting] = group.items;
        assert.ok(description.desc);
        const row = {
            setName(name)
            {
                this.name = name;
                return this;
            },
            setDesc(desc)
            {
                this.desc = desc;
                return this;
            },
        };
        description.render(row);
        assert.equal(row.name, '');
        assert.equal(row.desc, description.desc);
        assert.equal(firstSetting.control.key, key);
    }
    assert.deepEqual(controls.get('revisionMode').options, { off: 'Off', counter: 'Counter' });
    assert.equal(controls.get('initialRevision').type, 'number');
    assert.equal(controls.get('excludedFolders').type, 'textarea');
    const defaults = {
        created: 'created',
        updated: 'updated',
        revision: 'revision',
        revisionMode: 'Counter',
        initialRevision: '0',
        countRenames: 'On',
        countLinkUpdates: 'Off',
        externalChanges: 'Track only while Obsidian is open',
    };
    for (const [key, value] of Object.entries(defaults)) {
        const lines = items.find(item => item.control?.key === key).desc.split('\n');
        assert.equal(lines.pop(), `Default: ${value}.`);
        assert.ok(lines.length > 0);
        const options = controls.get(key).options;
        if (options) {
            assert.deepEqual(
                lines.map(line => line.split(' — ')[0]),
                Object.values(options).map(label => `• ${label}`),
            );
        }
    }
    assert.match(
        items.find(item => item.control?.key === 'excludedFolders').desc,
        /\nDefault: empty unless .+$/,
    );
    assert.equal(tab.getControlValue('excludedFolders'), '');
    assert.equal(tab.getControlValue('revisionMode'), 'counter');
    assert.equal(tab.getControlValue('externalChanges'), 'while-open');
    assert.deepEqual(controls.get('externalChanges').options, {
        always: 'Always track',
        'while-open': 'Track only while Obsidian is open',
        never: 'Never track',
    });
    assert.match(controls.get('created').validate('updated'), /distinct/);
    assert.match(controls.get('initialRevision').validate(0.5), /Initial revision/);
    assert.match(controls.get('excludedFolders').validate('../outside'), /vault-relative/);

    let opened = false;
    f.plugin.showActivityLog = () =>
    {
        opened = true;
    };
    items.find(item => item.name === 'Activity log').render({
        addButton(configure)
        {
            configure({
                setButtonText()
                {},
                onClick: (click) => click(),
            });
        },
    });
    assert.equal(opened, true);

    let refreshes = 0;
    tab.refreshDomState = () =>
    {
        refreshes++;
    };
    tab.setControlValue('created', 'creation');
    assert.equal(tab.getControlValue('created'), 'creation');
    assert.match(controls.get('updated').validate('creation'), /distinct/);
    tab.setControlValue('excludedFolders', 'private\r\n**/_assets/\n');
    tab.setControlValue('initialRevision', 10000);
    tab.setControlValue('countRenames', false);
    tab.setControlValue('countLinkUpdates', true);
    tab.setControlValue('externalChanges', 'never');
    tab.setControlValue('revisionMode', 'off');
    assert.equal(refreshes, 1);
    for (const key of ['revision', 'initialRevision', 'countRenames', 'countLinkUpdates']) {
        assert.equal(controls.get(key).disabled(), true);
    }
    assert.equal(f.plugin.settings.revisionMode, 'counter');
    assert.equal(f.plugin.settings.properties.created, 'created');
    await tab.hide();
    assert.deepEqual(
        f.plugin.settings,
        normalizeSettings({
            properties: { created: 'creation' },
            excludedFolders: ['private', '**/_assets'],
            initialRevision: 10000,
            countRenames: false,
            countLinkUpdates: true,
            externalChanges: 'never',
            revisionMode: 'off',
        }),
    );
    assert.equal(f.events.filter(event => event[0] === 'save-settings').length, 1);
    const afterSave = f.events.length;
    tab.setControlValue('revisionMode', 'off');
    await tab.hide();
    assert.equal(f.events.length, afterSave);
    await f.plugin.onunload();
});

test('a refused settings change restores the active values and reports the failure', async () =>
{
    const f = fixture();
    await f.plugin.onload();
    await f.ready();
    const tab = f.tabs[0];
    tab.refreshDomState = () =>
    {};
    f.plugin.runtime.pendingPaths = () => ['notes/Unfinished.md'];
    tab.setControlValue('revisionMode', 'off');
    await tab.hide();
    assert.equal(tab.getControlValue('revisionMode'), 'counter');
    assert.match(f.notices.at(-1), /Pending sessions/);
    assert.equal(f.events.some(event => event[0] === 'save-settings'), false);
    await f.plugin.onunload();
});

test('changing revision mode is refused while old sessions remain pending', async () =>
{
    const f = fixture();
    await f.plugin.onload();
    await f.ready();
    f.plugin.runtime.pendingPaths = () => ['notes/Unfinished.md'];
    await assert.rejects(
        f.plugin.applySettings({ revisionMode: 'off' }),
        /Pending sessions remain/,
    );
    assert.equal(f.plugin.settings.revisionMode, 'counter');
    assert.equal(f.events.at(-1)[1].revisionMode, 'counter');
    assert.equal(
        f.events.some((event) => event[0] === 'save-settings'),
        false,
    );
    await f.plugin.onunload();
});

test('changing property names is refused while failed old sessions remain, and tracking resumes under old names', async () =>
{
    const f = fixture();
    await f.plugin.onload();
    await f.ready();
    f.plugin.runtime.pendingPaths = () => ['notes/Unfinished.md'];
    await assert.rejects(
        f.plugin.applySettings({ properties: { revision: 'updated_revision' } }),
        /Pending sessions remain/,
    );
    assert.equal(f.plugin.settings.properties.revision, 'revision');
    assert.deepEqual(
        f.events.map((event) => event[0]),
        ['start', 'complete', 'stop', 'start'],
    );
    await f.plugin.onunload();
});

test('built entry exports an Obsidian plugin with only Obsidian/CodeMirror runtime dependencies', () =>
{
    const requireCalls = [];
    const api = {
        Plugin: class
        {},
        PluginSettingTab: class
        {},
    };
    const module = { exports: {} };
    runInNewContext(readFileSync(new URL('../dist/main.js', import.meta.url), 'utf8'), {
        module,
        exports: module.exports,
        require: (name) =>
        {
            requireCalls.push(name);
            if (name === 'obsidian') return api;
            if (name === '@codemirror/view') return { EditorView: {} };
            throw new Error('Unexpected dependency: ' + name);
        },
    });
    assert.equal(typeof module.exports.default, 'function');
    assert.ok(new module.exports.default() instanceof api.Plugin);
    assert.deepEqual([...new Set(requireCalls)].sort(), ['@codemirror/view', 'obsidian']);
});

test('setup persists the configured attachment exclusion and initializes it once', async () =>
{
    const f = fixture();
    f.plugin.app.vault = {
        configDir: 'preferences',
        adapter: {
            read: async (path) =>
            {
                assert.equal(path, 'preferences/app.json');
                return JSON.stringify({ attachmentFolderPath: './_assets' });
            },
        },
    };
    await f.plugin.onload();
    await f.ready();
    assert.deepEqual(f.plugin.settings.excludedFolders, ['**/_assets']);
    assert.deepEqual(f.events[0][1].excludedFolders, ['**/_assets']);
    assert.equal(f.events[0][0], 'save-settings');
    assert.equal(f.events[0][1].attachmentExclusionsInitialized, true);
    await f.plugin.onunload();
});

test('setup appends only the configured attachment rule to existing lists', async () =>
{
    for (const excludedFolders of [[], ['private', '**/media']]) {
        const f = fixture({ excludedFolders });
        let reads = 0;
        f.plugin.app.vault = {
            adapter: {
                read: async () =>
                {
                    reads++;
                    return JSON.stringify({ attachmentFolderPath: './_assets' });
                },
            },
        };
        await f.plugin.onload();
        assert.deepEqual(f.plugin.settings.excludedFolders, [...excludedFolders, '**/_assets']);
        assert.equal(reads, 1);
        assert.equal(f.events[0][1].attachmentExclusionsInitialized, true);
        await f.plugin.onunload();
    }
});

test('setup deduplicates normalized attachment rules and does not restore deliberate removals', async () =>
{
    const f = fixture({ excludedFolders: ['private', '**/_assets/'] });
    f.plugin.app.vault = {
        adapter: { read: async () => JSON.stringify({ attachmentFolderPath: './_assets' }) },
    };
    await f.plugin.onload();
    await f.ready();
    assert.deepEqual(f.plugin.settings.excludedFolders, ['private', '**/_assets']);
    await f.plugin.applySettings({ ...f.plugin.settings, excludedFolders: [] });
    const persisted = f.events.filter((event) => event[0] === 'save-settings').at(-1)[1];
    assert.equal(persisted.attachmentExclusionsInitialized, true);
    const restarted = fixture(persisted);
    let reads = 0;
    restarted.plugin.app.vault = {
        adapter: {
            read: async () =>
            {
                reads++;
                return '{}';
            },
        },
    };
    await restarted.plugin.onload();
    assert.deepEqual(restarted.plugin.settings.excludedFolders, []);
    assert.equal(reads, 0);
    assert.equal(restarted.events.length, 0);
    await restarted.plugin.onunload();
    await f.plugin.onunload();
});

test('setup handles all four attachment modes and retries if configuration was unavailable', async () =>
{
    for (
        const [attachmentFolderPath, expected] of [
            ['attachments', ['attachments']],
            ['./media', ['**/media']],
            ['', []],
            ['.', []],
        ]
    ) {
        const f = fixture();
        f.plugin.app.vault = {
            adapter: { read: async () => JSON.stringify({ attachmentFolderPath }) },
        };
        await f.plugin.onload();
        assert.deepEqual(f.plugin.settings.excludedFolders, expected);
        assert.equal(f.events[0][1].attachmentExclusionsInitialized, true);
        await f.plugin.onunload();
    }
    const f = fixture();
    let unavailable = true;
    f.plugin.app.vault = {
        adapter: {
            read: async () =>
            {
                if (unavailable) throw new Error('temporarily unavailable');
                return JSON.stringify({ attachmentFolderPath: './_assets' });
            },
        },
    };
    await f.plugin.loadSettings();
    assert.equal(f.plugin.attachmentExclusionsInitialized, false);
    assert.equal(f.events.length, 0);
    unavailable = false;
    await f.plugin.loadSettings();
    assert.deepEqual(f.plugin.settings.excludedFolders, ['**/_assets']);
    assert.equal(f.events.length, 1);
});

test('external change mode follows vault settings across devices, ignoring old local choices', async () =>
{
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    const storage = new Map();
    Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: {
            getItem: (key) => storage.get(key),
            setItem: (key, value) => storage.set(key, value),
        },
    });
    try {
        const f = fixture();
        f.plugin.app.vault = { getName: () => 'Test vault' };
        await f.plugin.onload();
        await f.ready();
        assert.equal(f.events[0][1].externalChanges, 'while-open');
        await f.plugin.applySettings({ ...f.plugin.settings, externalChanges: 'always' });
        const saved = f.events.find((event) => event[0] === 'save-settings')[1];
        assert.equal(saved.externalChanges, 'always');
        assert.equal(f.events.at(-1)[1].externalChanges, 'always');
        await f.plugin.onunload();
        const restarted = fixture(saved);
        storage.set('revision-marks.external-changes:Other%20device', 'never');
        restarted.plugin.app.vault = { getName: () => 'Other device' };
        await restarted.plugin.onload();
        assert.equal(restarted.plugin.settings.externalChanges, 'always');
        await restarted.plugin.onunload();
    } finally {
        if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
        else delete globalThis.localStorage;
    }
});
