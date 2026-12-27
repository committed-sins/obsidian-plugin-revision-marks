import assert from 'node:assert/strict';
import test from 'node:test';
import {
    ACTIVITY_LOG_LIMIT,
    createActivityLog,
    formatActivityEntry,
} from '../src/activity-log.mjs';
import { startEditSessions } from '../src/obsidian-runtime.mjs';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const info = (text) =>
{
    const match = text.match(/^---\n([\s\S]*?)\n---\n/);
    return match ?
        { exists: true, frontmatter: match[1], contentStart: match[0].length } :
        { exists: false };
};
const note = (body) =>
    `---\n${
        JSON.stringify({ created: '2020-01-01', updated: '2020-01-01', revision: 1 })
    }\n---\n${body}`;

// Matches Obsidian 1.15's quit task collector, including immediate add execution
// and the snapshot taken by Promise.all in promise().
class QuitTasks
{
    promises = [];
    add(fn)
    {
        this.promises.push(fn());
    }
    addPromise(promise)
    {
        this.promises.push(promise);
    }
    promise()
    {
        return Promise.all(this.promises);
    }
}

async function fixture(run)
{
    const originals = new Map(
        ['localStorage', 'window', 'document'].map((key) => [
            key,
            Object.getOwnPropertyDescriptor(globalThis, key),
        ]),
    );
    const callbacks = new Map(),
        journal = new Map();
    const emitter = (prefix) => ({
        on(name, fn)
        {
            callbacks.set(prefix + name, fn);
            return prefix + name;
        },
        offref(key)
        {
            callbacks.delete(key);
        },
    });
    const surface = (prefix) => ({
        addEventListener(name, fn)
        {
            callbacks.set(prefix + name, fn);
        },
        removeEventListener(name)
        {
            callbacks.delete(prefix + name);
        },
    });
    const document = { ...surface('document:'), visibilityState: 'visible' };
    for (
        const [key, value] of Object.entries({
            document,
            window: surface('window:'),
            localStorage: {
                getItem: (key) => journal.get(key),
                setItem: (key, value) => journal.set(key, value),
            },
        })
    )
        Object.defineProperty(globalThis, key, { configurable: true, value });
    const file = { extension: 'md', path: 'notes/synthetic.md', stat: { mtime: 1730000000000 } };
    let disk = note('before'),
        buffer = disk,
        modeData = disk,
        extension,
        saves = 0,
        writes = 0,
        runtime,
        mode = 'source';
    const view = {
        file,
        dirty: false,
        data: disk,
        lastSavedData: disk,
        savePromise: null,
        editor: { getValue: () => buffer },
        getMode: () => mode,
        getViewData: () => modeData,
        // Model TextFileView.save: the view mode, not editor.getValue(), supplies the write.
        async save()
        {
            saves++;
            this.dirty = false;
            while (this.savePromise) await this.savePromise;
            const text = this.getViewData();
            if (this.lastSavedData !== null && this.lastSavedData !== text) {
                this.data = this.lastSavedData = text;
                disk = text;
                file.stat.mtime += 1000;
            }
        },
    };
    const api = {
        getFrontMatterInfo: info,
        parseYaml: JSON.parse,
        formatDate: (value) => value,
        EditorView: { updateListener: { of: (fn) => fn } },
        editorInfoField: 'info',
        Platform: { isMobile: true },
        Notice: class
        {},
        owner: {
            registerEditorExtension: (fn) =>
            {
                extension = fn;
            },
        },
    };
    const app = {
        commands: {
            commands: {
                'editor:save-file': {
                    checkCallback(checking)
                    {
                        if (!checking) void view.save();
                        return true;
                    },
                },
            },
        },
        workspace: {
            ...emitter('workspace:'),
            getActiveFile: () => file,
            iterateAllLeaves: (fn) => fn({ view }),
        },
        vault: {
            ...emitter('vault:'),
            adapter: {},
            getName: () => 'shutdown-fixture',
            getAbstractFileByPath: (path) => (path === file.path ? file : null),
            read: async () => disk,
        },
        fileManager: {
            async processFrontMatter(_file, update)
            {
                const metadata = info(disk).exists ? JSON.parse(info(disk).frontmatter) : {};
                update(metadata);
                writes++;
                disk = `---\n${JSON.stringify(metadata)}\n---\n${
                    disk.slice(info(disk).contentStart)
                }`;
                buffer =
                    modeData =
                    view.data =
                    view.lastSavedData =
                        disk;
            },
        },
    };
    const edit = (after = note('edited body must survive')) =>
    {
        const before = buffer;
        buffer = modeData = after;
        view.dirty = true;
        extension({
            docChanged: true,
            transactions: [{ isUserEvent: (event) => event === 'input' }],
            startState: { doc: { toString: () => before } },
            state: {
                doc: { toString: () => buffer },
                field: () => ({ file, editor: view.editor }),
            },
        });
    };
    const start = () =>
    {
        runtime = startEditSessions(app, api);
    };
    const end = async () =>
    {
        const previous = runtime;
        runtime = undefined;
        await previous?.stop();
    };
    try {
        start();
        await run({
            app,
            api,
            callbacks,
            journal,
            document,
            view,
            edit,
            start,
            end,
            setContent: (text) =>
            {
                disk =
                    buffer =
                    modeData =
                    view.data =
                    view.lastSavedData =
                        text;
            },
            setMode: (value) =>
            {
                mode = value;
                callbacks.get('workspace:layout-change')();
            },
            setDisk: (text) =>
            {
                disk = text;
                file.stat.mtime += 1000;
            },
            clearMode: () =>
            {
                modeData = '';
            },
            disk: () => disk,
            saves: () => saves,
            writes: () => writes,
            complete: () => runtime.complete(),
            pending: () => runtime.pendingPaths(),
        });
    } finally {
        await end();
        for (const [key, descriptor] of originals) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    }
}

test('quit and unload never save a cleared view mode over a valid saved editor buffer', async () =>
{
    await fixture(async (f) =>
    {
        f.edit();
        await f.view.save();
        const saved = f.disk(),
            saves = f.saves();
        f.clearMode();
        const tasks = [];
        f.callbacks.get('workspace:quit')({ add: (fn) => tasks.push(fn()) });
        await Promise.all(tasks);
        await f.end();
        assert.equal(f.disk(), saved, 'shutdown must preserve the full saved body');
        assert.equal(f.saves(), saves, 'plugin must never call native view.save');
        assert.equal(f.writes(), 0, 'shutdown performs no frontmatter writes');
        assert.ok(
            [...f.journal.values()].some((raw) =>
                JSON.parse(raw).entries?.some((entry) => entry.path === 'notes/synthetic.md')
            ),
        );
    });
});

test('timestamp-only mode leaves missing and existing revision values untouched, including strings', async () =>
{
    for (const revision of [undefined, 7, '1.2.3']) {
        await fixture(async (f) =>
        {
            await f.end();
            f.api.revisionMode = 'off';
            const metadata = { id: 'keep', ...(revision === undefined ? {} : { revision }) };
            const before = `---\n${JSON.stringify(metadata)}\n---\nbefore`;
            f.setContent(before);
            f.start();
            const after = `---\n${JSON.stringify(metadata)}\n---\nafter`;
            // Establish a baseline, then observe a native Properties/file edit.
            await f.callbacks.get('vault:modify')(f.view.file);
            f.setContent(after);
            f.view.file.stat.mtime += 1000;
            await f.callbacks.get('vault:modify')(f.view.file);
            await f.complete();
            const written = JSON.parse(info(f.disk()).frontmatter);
            assert.equal(written.revision, revision);
            assert.equal(Object.hasOwn(written, 'revision'), revision !== undefined);
            assert.equal(written.created, written.updated);
            assert.equal(written.id, 'keep');
            assert.ok(f.disk().endsWith('after'));
            assert.equal(f.writes(), 1);
            assert.equal(f.saves(), 0);
            assert.deepEqual(Object.keys(written), [
                ...Object.keys(metadata),
                'created',
                'updated',
            ]);
            await f.end();
            f.start();
            await wait(20);
            assert.equal(f.writes(), 1);
        });
    }
});

test('timestamp-only recovery recognizes an interrupted commit that inserted created', async () =>
{
    await fixture(async (f) =>
    {
        await f.end();
        f.api.revisionMode = 'off';
        f.setContent('before');
        f.start();
        await f.callbacks.get('vault:modify')(f.view.file);
        f.setContent('after');
        f.view.file.stat.mtime += 1000;
        await f.callbacks.get('vault:modify')(f.view.file);
        const process = f.app.fileManager.processFrontMatter,
            log = console.error;
        f.app.fileManager.processFrontMatter = async (...args) =>
        {
            await process(...args);
            void f.end(); // Teardown prevents the same flush from immediately retrying.
            throw new Error('synthetic interruption after write');
        };
        try {
            console.error = () =>
            {};
            await f.complete();
        } finally {
            console.error = log;
        }
        assert.equal(f.writes(), 1);
        assert.ok(
            [...f.journal.values()].some((raw) =>
                JSON.parse(raw).entries?.some((entry) => entry.path === f.view.file.path)
            ),
        );
        await f.end();
        f.app.fileManager.processFrontMatter = process;
        f.start();
        await wait(60);
        assert.equal(f.writes(), 1);
        assert.equal(f.pending().length, 0);
        assert.equal(Object.hasOwn(JSON.parse(info(f.disk()).frontmatter), 'revision'), false);
    });
});

test('timestamp-only editor completion updates the timestamp without incrementing the existing revision', async () =>
{
    await fixture(async (f) =>
    {
        await f.end();
        f.api.revisionMode = 'off';
        f.start();
        f.edit();
        await f.view.save();
        await f.complete();
        const metadata = JSON.parse(info(f.disk()).frontmatter);
        assert.equal(metadata.revision, 1);
        assert.equal(metadata.created, '2020-01-01');
        assert.equal(metadata.updated, new Date(f.view.file.stat.mtime).toISOString());
        assert.equal(f.writes(), 1);
        assert.equal(f.saves(), 1);
    });
});

test('timestamp-only unchanged content and complete property undo produce no write', async () =>
{
    await fixture(async (f) =>
    {
        await f.end();
        f.api.revisionMode = 'off';
        f.start();
        const before = f.disk();
        await f.callbacks.get('vault:modify')(f.view.file);
        await f.complete();
        assert.equal(f.writes(), 0);
        f.setContent(before.replace('"revision":1', '"revision":"manual"'));
        await f.callbacks.get('vault:modify')(f.view.file);
        assert.equal(f.pending().length, 1);
        f.setContent(before);
        await f.callbacks.get('vault:modify')(f.view.file);
        await f.complete();
        assert.equal(f.disk(), before);
        assert.equal(f.writes(), 0);
        assert.equal(f.pending().length, 0);
    });
});

test('unsaved completion is deferred; native save then completes exactly once', async () =>
{
    await fixture(async (f) =>
    {
        f.edit();
        const saved = f.disk();
        await f.complete();
        assert.equal(f.disk(), saved);
        assert.equal(f.saves(), 0);
        assert.equal(f.pending().length, 1);
        f.app.commands.commands['editor:save-file'].checkCallback(false);
        await wait(60);
        assert.equal(f.saves(), 1);
        assert.equal(f.writes(), 1);
        assert.equal(JSON.parse(info(f.disk()).frontmatter).revision, 2);
        await f.complete();
        assert.equal(f.writes(), 1);
    });
});

test('queued completion is cancelled by quit; journal recovery completes once on restart', async () =>
{
    await fixture(async (f) =>
    {
        f.edit();
        await f.view.save();
        const completion = f.complete();
        const tasks = [];
        f.callbacks.get('workspace:quit')({ add: (fn) => tasks.push(fn()) });
        await Promise.all([completion, ...tasks]);
        await f.end();
        assert.equal(f.writes(), 0);
        f.start();
        await wait(60);
        assert.equal(f.writes(), 1);
        assert.equal(JSON.parse(info(f.disk()).frontmatter).revision, 2);
        await f.end();
        f.start();
        await wait(60);
        assert.equal(f.writes(), 1);
    });
});

test('mobile background completes a saved session before returning, once across duplicate events', async () =>
{
    await fixture(async (f) =>
    {
        f.edit();
        await f.view.save();
        f.document.visibilityState = 'hidden';
        const background = f.callbacks.get('document:visibilitychange')();
        f.callbacks.get('window:blur')();
        f.callbacks.get('window:pagehide')();
        await background;
        const metadata = JSON.parse(info(f.disk()).frontmatter);
        assert.equal(metadata.revision, 2);
        assert.equal(metadata.updated, new Date(f.view.file.stat.mtime).toISOString());
        assert.ok(f.disk().endsWith('edited body must survive'));
        assert.equal(f.writes(), 1);
        assert.equal(f.pending().length, 0);
        assert.equal(f.saves(), 1);
        f.document.visibilityState = 'visible';
        f.callbacks.get('document:visibilitychange')();
        await wait(60);
        assert.equal(f.writes(), 1);
        assert.equal(f.saves(), 1);
    });
});

test('mobile blur waits for an existing native save without invoking another save', async () =>
{
    await fixture(async (f) =>
    {
        f.edit();
        let release;
        const gate = new Promise((resolve) =>
        {
            release = resolve;
        });
        f.view.savePromise = gate.then(() =>
        {
            f.view.savePromise = null;
            return f.view.save();
        });
        const background = f.callbacks.get('window:blur')();
        await wait(20);
        assert.equal(f.writes(), 0);
        release();
        await background;
        assert.equal(f.saves(), 1);
        assert.equal(f.writes(), 1);
        assert.equal(JSON.parse(info(f.disk()).frontmatter).revision, 2);
    });
});

test('mobile blur keeps unsaved changes pending until Obsidian saves them', async () =>
{
    await fixture(async (f) =>
    {
        const saved = f.disk();
        f.edit();
        await f.callbacks.get('window:blur')();
        assert.equal(f.disk(), saved);
        assert.equal(f.saves(), 0);
        assert.equal(f.writes(), 0);
        assert.equal(f.pending().length, 1);
        await f.view.save();
        f.callbacks.get('window:focus')();
        await f.complete();
        assert.equal(f.writes(), 1);
        assert.equal(f.saves(), 1);
        assert.ok(f.disk().endsWith('edited body must survive'));
    });
});

test('mobile blur defers a cleared editor and recovers the saved body on restart', async () =>
{
    await fixture(async (f) =>
    {
        f.edit();
        await f.view.save();
        const saved = f.disk();
        f.clearMode();
        await f.callbacks.get('window:blur')();
        assert.equal(f.disk(), saved);
        assert.equal(f.writes(), 0);
        assert.equal(f.pending().length, 1);
        await f.end();
        f.setContent(saved);
        f.start();
        await f.complete();
        assert.equal(f.writes(), 1);
        assert.equal(f.saves(), 1);
        assert.ok(f.disk().endsWith('edited body must survive'));
    });
});

test('plugin unload without quit preserves saved content even after the mode clears', async () =>
{
    await fixture(async (f) =>
    {
        f.edit();
        await f.view.save();
        const saved = f.disk();
        f.clearMode();
        await f.end();
        assert.equal(f.disk(), saved);
        assert.equal(f.saves(), 1);
        assert.equal(f.writes(), 0);
    });
});

test('cleared or detached views defer completion even outside shutdown', async () =>
{
    await fixture(async (f) =>
    {
        f.edit();
        await f.view.save();
        const saved = f.disk();
        f.clearMode();
        await f.complete();
        assert.equal(f.disk(), saved);
        assert.equal(f.pending().length, 1);
        assert.equal(f.writes(), 0);
        assert.equal(f.saves(), 1);
    });
});

test('boolean native Save command waits for its existing savePromise without a second save', async () =>
{
    await fixture(async (f) =>
    {
        let release;
        const gate = new Promise((resolve) =>
        {
            release = resolve;
        });
        const nativeSave = f.view.save.bind(f.view);
        f.view.save = () =>
        {
            f.view.savePromise = gate.then(() =>
            {
                f.view.savePromise = null;
                return nativeSave();
            });
            return f.view.savePromise;
        };
        f.edit();
        assert.equal(f.app.commands.commands['editor:save-file'].checkCallback(false), true);
        await wait(20);
        assert.equal(f.writes(), 0);
        assert.equal(f.saves(), 0);
        release();
        await wait(60);
        assert.equal(f.writes(), 1);
        assert.equal(f.saves(), 1);
    });
});

test('quit cancels a completion already waiting for native save', async () =>
{
    await fixture(async (f) =>
    {
        f.edit();
        await f.view.save();
        let release;
        f.view.savePromise = new Promise((resolve) =>
        {
            release = resolve;
        });
        const completion = f.complete();
        await wait(20);
        const tasks = [];
        f.callbacks.get('workspace:quit')({ add: (fn) => tasks.push(fn()) });
        const pending = f.view.savePromise;
        f.view.savePromise = null;
        release();
        await pending;
        await Promise.all([completion, ...tasks]);
        assert.equal(f.writes(), 0);
        assert.equal(f.saves(), 1);
    });
});

test('quit between processFrontMatter scheduling and callback prevents metadata mutation', async () =>
{
    await fixture(async (f) =>
    {
        f.edit();
        await f.view.save();
        const saved = f.disk();
        const process = f.app.fileManager.processFrontMatter;
        let entered, release;
        const scheduled = new Promise((resolve) =>
        {
            entered = resolve;
        });
        const gate = new Promise((resolve) =>
        {
            release = resolve;
        });
        f.app.fileManager.processFrontMatter = async (...args) =>
        {
            entered();
            await gate;
            return process(...args);
        };
        const completion = f.complete();
        await scheduled;
        const tasks = [];
        f.callbacks.get('workspace:quit')({ add: (fn) => tasks.push(fn()) });
        release();
        await Promise.all([completion, ...tasks]);
        assert.equal(f.disk(), saved);
        assert.equal(f.writes(), 0);
        assert.equal(f.pending().length, 1);
    });
});

test('desktop quit waits for native tasks and metadata persistence before allowing exit, without saving twice', async () =>
{
    await fixture(async (f) =>
    {
        f.api.Platform.isMobile = false;
        f.edit();
        let releaseNative, releaseMetadata, metadataEntered;
        const nativeGate = new Promise((resolve) =>
        {
            releaseNative = resolve;
        });
        const metadataGate = new Promise((resolve) =>
        {
            releaseMetadata = resolve;
        });
        const entered = new Promise((resolve) =>
        {
            metadataEntered = resolve;
        });
        const process = f.app.fileManager.processFrontMatter;
        f.app.fileManager.processFrontMatter = async (...args) =>
        {
            metadataEntered();
            await metadataGate;
            return process(...args);
        };
        const tasks = new QuitTasks();
        tasks.addPromise(nativeGate.then(() => f.view.save())); // Core handler precedes plugin handler.
        f.callbacks.get('workspace:quit')(tasks);
        let exited = false;
        const exit = tasks.promise().then(() =>
        {
            exited = true;
        });
        await wait(20);
        assert.equal(exited, false);
        assert.equal(f.writes(), 0);
        assert.equal(f.saves(), 0);
        releaseNative();
        await entered;
        assert.equal(exited, false, 'quit remains blocked until metadata is persisted');
        assert.equal(f.saves(), 1);
        assert.equal(f.writes(), 0);
        releaseMetadata();
        await exit;
        assert.equal(f.writes(), 1);
        assert.equal(f.saves(), 1);
        assert.equal(f.pending().length, 0);
        assert.equal(JSON.parse(info(f.disk()).frontmatter).revision, 2);
        assert.ok(f.disk().endsWith('edited body must survive'));
        await f.end();
        f.start();
        await wait(60);
        assert.equal(f.writes(), 1, 'restart does not double count');
    });
});

test('desktop quit skips cleared views, retains recovery and never calls view.save', async () =>
{
    await fixture(async (f) =>
    {
        f.api.Platform.isMobile = false;
        f.edit();
        await f.view.save();
        const saved = f.disk();
        f.clearMode();
        const tasks = new QuitTasks();
        f.callbacks.get('workspace:quit')(tasks);
        await tasks.promise();
        assert.equal(f.disk(), saved);
        assert.equal(f.writes(), 0);
        assert.equal(f.saves(), 1);
        assert.equal(f.pending().length, 1);
    });
});

test('a rejected native quit save leaves metadata pending and does not hang the plugin task', async () =>
{
    await fixture(async (f) =>
    {
        f.api.Platform.isMobile = false;
        f.edit();
        const saved = f.disk(),
            tasks = new QuitTasks();
        const originalError = console.error;
        try {
            console.error = () =>
            {};
            tasks.addPromise(Promise.reject(new Error('synthetic native write failure')));
            f.callbacks.get('workspace:quit')(tasks);
            await assert.rejects(tasks.promise(), /synthetic native write failure/);
            await Promise.allSettled(tasks.promises);
        } finally {
            console.error = originalError;
        }
        assert.equal(f.disk(), saved);
        assert.equal(f.writes(), 0);
        assert.equal(f.pending().length, 1);
    });
});

test('plugin unload while desktop quit waits cancels metadata completion', async () =>
{
    await fixture(async (f) =>
    {
        f.api.Platform.isMobile = false;
        f.edit();
        await f.view.save();
        const saved = f.disk();
        let release;
        const tasks = new QuitTasks();
        tasks.addPromise(
            new Promise((resolve) =>
            {
                release = resolve;
            }),
        );
        f.callbacks.get('workspace:quit')(tasks);
        await f.end();
        release();
        await tasks.promise();
        assert.equal(f.disk(), saved);
        assert.equal(f.writes(), 0);
    });
});

test('duplicate desktop quit events join the same completion task without incrementing twice', async () =>
{
    await fixture(async (f) =>
    {
        f.api.Platform.isMobile = false;
        f.edit();
        await f.view.save();
        const tasks = new QuitTasks();
        f.callbacks.get('workspace:quit')(tasks);
        f.callbacks.get('workspace:quit')(tasks);
        await tasks.promise();
        assert.equal(f.writes(), 1);
        assert.equal(f.saves(), 1);
    });
});

test('desktop quit completes multiple native-saved notes, including Properties changes', async () =>
{
    await fixture(async (f) =>
    {
        f.api.Platform.isMobile = false;
        const otherFile = { path: 'notes/other.md', stat: { mtime: 1730000000000 } };
        let otherDisk = note('other body'),
            otherBuffer = otherDisk,
            otherWrites = 0;
        const otherView = {
            file: otherFile,
            dirty: false,
            editor: { getValue: () => otherBuffer },
            getViewData: () => otherBuffer,
        };
        const lookup = f.app.vault.getAbstractFileByPath,
            read = f.app.vault.read;
        const process = f.app.fileManager.processFrontMatter;
        f.app.workspace.iterateAllLeaves = (fn) =>
        {
            fn({ view: f.view });
            fn({ view: otherView });
        };
        f.app.vault.getAbstractFileByPath = (path) =>
            path === otherFile.path ? otherFile : lookup(path);
        f.app.vault.read = (file) => (file === otherFile ? Promise.resolve(otherDisk) : read(file));
        f.app.fileManager.processFrontMatter = async (file, update) =>
        {
            if (file !== otherFile) return process(file, update);
            const metadata = JSON.parse(info(otherDisk).frontmatter);
            update(metadata);
            otherWrites++;
            otherDisk =
                otherBuffer =
                    `---\n${JSON.stringify(metadata)}\n---\n${
                        otherDisk.slice(info(otherDisk).contentStart)
                    }`;
        };
        await f.callbacks.get('vault:modify')(otherFile); // Establish a known baseline.
        f.edit();
        const tasks = new QuitTasks();
        tasks.addPromise(
            Promise.resolve().then(async () =>
            {
                await f.view.save();
                otherDisk = otherBuffer = otherDisk.replace(
                    '"revision":1',
                    '"revision":1,"tags":["property-edit"]',
                );
                otherFile.stat.mtime += 1000;
                await f.callbacks.get('vault:modify')(otherFile);
            }),
        );
        f.callbacks.get('workspace:quit')(tasks);
        await tasks.promise();
        assert.equal(f.writes(), 1);
        assert.equal(otherWrites, 1);
        assert.equal(f.pending().length, 0);
        assert.equal(JSON.parse(info(otherDisk).frontmatter).revision, 2);
        assert.deepEqual(JSON.parse(info(otherDisk).frontmatter).tags, ['property-edit']);
        assert.ok(otherDisk.endsWith('other body'));
        assert.equal(f.saves(), 1);
    });
});

test('edit then rename then immediate quit recovers at the new path and counts once', async () =>
{
    for (const mobile of [true, false]) {
        await fixture(async (f) =>
        {
            f.api.Platform.isMobile = mobile;
            f.edit();
            await f.view.save();
            const file = f.view.file, oldPath = file.path;
            file.path = 'notes/renamed.md';
            f.callbacks.get('vault:rename')(file, oldPath);
            const tasks = new QuitTasks();
            f.callbacks.get('workspace:quit')(tasks);
            await tasks.promise();
            await f.end();
            f.start();
            await f.complete();
            assert.equal(JSON.parse(info(f.disk()).frontmatter).revision, 2);
            assert.ok(f.disk().endsWith('edited body must survive'));
            assert.equal(f.writes(), 1);
            assert.deepEqual(f.pending(), []);
        });
    }
});

test('runtime counts file renames only when enabled and never counts folder renames', async () =>
{
    for (const enabled of [false, true]) {
        await fixture(async (f) =>
        {
            await f.end();
            f.api.countRenames = enabled;
            f.start();
            const file = f.view.file, oldPath = file.path;
            file.path = 'notes/renamed.md';
            f.callbacks.get('vault:rename')(file, oldPath);
            await f.complete();
            assert.equal(f.writes(), enabled ? 1 : 0);
            file.path = 'moved/renamed.md';
            f.callbacks.get('vault:rename')({ path: 'moved' }, 'notes');
            await f.complete();
            assert.equal(f.writes(), enabled ? 1 : 0);
        });
    }
});

test('unexcluded Templater source produces neither notices nor metadata writes and rendered notes remain trackable', async () =>
{
    await fixture(async (f) =>
    {
        const notices = [];
        f.api.Notice = class
        {
            constructor(message)
            {
                notices.push(message);
            }
        };
        f.view.file.path = 'templates/Example.md';
        const source =
            "---\n<% 'created: ' %><% tp.date.now('YYYY-MM-DD[T]HH:mm:ssZ') %>\n---\nTemplate";
        f.setContent(source);
        f.callbacks.get('vault:modify')(f.view.file);
        await f.complete();
        await f.end();
        assert.deepEqual(notices, []);
        assert.equal(f.disk(), source);
        assert.equal(f.writes(), 0);
        f.view.file.path = 'notes/rendered.md';
        f.setContent(note('rendered note'));
        f.start();
        f.edit();
        await f.view.save();
        await f.complete();
        assert.equal(f.writes(), 1);
        assert.equal(JSON.parse(info(f.disk()).frontmatter).revision, 2);
    });
});

test('switching to reading completes saved changes once, while returning to source cancels a pending boundary', async () =>
{
    await fixture(async (f) =>
    {
        f.edit();
        await f.view.save();
        f.setMode('preview');
        await wait(220);
        assert.equal(f.writes(), 1);
        assert.equal(JSON.parse(info(f.disk()).frontmatter).revision, 2);
        f.setMode('preview');
        await wait(180);
        assert.equal(f.writes(), 1);
        f.setMode('source');
        f.edit(f.disk() + ' more');
        await f.view.save();
        f.setMode('preview');
        f.setMode('source');
        await wait(180);
        assert.equal(f.writes(), 1);
        assert.equal(f.pending().length, 1);
        f.setMode('preview');
        await wait(220);
        assert.equal(f.writes(), 2);
    });
});

test('reading mode preserves unchanged/undone sessions and waits for native persistence', async () =>
{
    await fixture(async (f) =>
    {
        const before = f.disk();
        f.setMode('preview');
        await wait(180);
        assert.equal(f.writes(), 0);
        f.setMode('source');
        f.edit();
        f.edit(before);
        await f.view.save();
        f.setMode('preview');
        await wait(180);
        assert.equal(f.writes(), 0);
        f.setMode('source');
        f.edit();
        f.setMode('preview');
        await wait(180);
        assert.equal(f.writes(), 0);
        await f.view.save();
        f.callbacks.get('vault:modify')(f.view.file);
        await wait(100);
        assert.equal(f.writes(), 1);
    });
});

test('Properties edits in reading view complete even with an absent or stale hidden editor', async () =>
{
    await fixture(async (f) =>
    {
        f.api.fileChangeDelayMs = 20;
        await f.complete(); // Establish the known baseline.
        f.setMode('preview');
        f.view.editor = undefined;
        const changed = f.disk().replace('"revision":1', '"revision":1,"tags":["reading"]');
        f.setDisk(changed);
        f.callbacks.get('vault:modify')(f.view.file);
        await wait(100);
        assert.equal(f.writes(), 1);
        assert.equal(JSON.parse(info(f.disk()).frontmatter).revision, 2);
        assert.deepEqual(JSON.parse(info(f.disk()).frontmatter).tags, ['reading']);
    });
});

test('a second source view of the same file prevents reading-mode completion', async () =>
{
    await fixture(async (f) =>
    {
        f.edit();
        await f.view.save();
        const second = { ...f.view, getMode: () => 'source' };
        f.app.workspace.iterateAllLeaves = (callback) =>
        {
            callback({ view: f.view });
            callback({ view: second });
        };
        f.setMode('preview');
        await wait(220);
        assert.equal(f.writes(), 0);
        second.getMode = () => 'preview';
        f.callbacks.get('workspace:layout-change')();
        await wait(220);
        assert.equal(f.writes(), 1);
    });
});

test('native link-update events wait for fresh metadata and respect the independent revision option', async () =>
{
    for (const countLinkUpdates of [false, true]) {
        await fixture(async (f) =>
        {
            await f.end();
            f.api.countLinkUpdates = countLinkUpdates;
            const source = f.view.file,
                target = { path: 'docs/Old.md', extension: 'md', stat: { mtime: 1 } };
            let reference = '[[Old]]';
            const cache = () =>
            {
                const start = f.disk().indexOf(reference);
                return {
                    links: [{
                        original: reference,
                        link: reference.slice(2, -2),
                        position: {
                            start: { offset: start },
                            end: { offset: start + reference.length },
                        },
                    }],
                };
            };
            let currentCache;
            f.app.metadataCache = {
                resolvedLinks: { [source.path]: { [target.path]: 1 } },
                on(event, callback)
                {
                    f.callbacks.set('metadata:' + event, callback);
                    return 'metadata:' + event;
                },
                offref(key)
                {
                    f.callbacks.delete(key);
                },
                getFileCache: (file) => file === source ? currentCache : {},
                getFirstLinkpathDest: (link) =>
                    link + '.md' === target.path.split('/').at(-1) ? target : null,
            };
            f.app.vault.getAbstractFileByPath = (path) =>
                path === source.path ? source : path === target.path ? target : null;
            f.app.vault.read = async (file) => file === source ? f.disk() : note('target');
            f.setContent(note('Link: [[Old]]'));
            currentCache = cache();
            f.start();
            await f.complete();
            const oldPath = target.path;
            target.path = 'docs/New.md';
            f.callbacks.get('vault:rename')(target, oldPath);
            f.setContent(note('Link: [[New]]'));
            f.callbacks.get('vault:modify')(source);
            await wait(50);
            if (!countLinkUpdates)
                assert.deepEqual(f.pending(), [], 'stale cache must not invent an edit');
            reference = '[[New]]';
            currentCache = cache();
            f.callbacks.get('metadata:changed')?.(source);
            await f.complete();
            assert.equal(f.writes(), 1);
            assert.equal(JSON.parse(info(f.disk()).frontmatter).revision, countLinkUpdates ? 2 : 1);
        });
    }
});

test('vault create initializes at zero without interrupting typing; the first edit finishes at one', async () =>
{
    for (const editBeforeCompletion of [false, true]) {
        await fixture(async (f) =>
        {
            f.setContent('new note');
            await f.callbacks.get('vault:create')(f.view.file);
            assert.equal(f.writes(), 0, 'do not stamp while the note is actively being edited');
            if (editBeforeCompletion) {
                f.edit('first edit');
                await f.view.save();
            }
            await f.complete();
            assert.equal(
                JSON.parse(info(f.disk()).frontmatter).revision,
                editBeforeCompletion ? 1 : 0,
            );
            f.edit(f.disk() + ' later edit');
            await f.view.save();
            await f.complete();
            assert.equal(
                JSON.parse(info(f.disk()).frontmatter).revision,
                editBeforeCompletion ? 2 : 1,
            );
        });
    }
});

test('activity log records successful metadata updates with their source and exact changed fields', async () =>
{
    await fixture(async (f) =>
    {
        f.api.activityLog = createActivityLog(globalThis.localStorage, 'synthetic');
        f.setContent('before');
        f.edit('changed');
        await f.complete();
        assert.deepEqual(f.api.activityLog.read(), [], 'unsaved writes are not logged');
        await f.view.save();
        await f.complete();
        await f.complete();
        const entries = createActivityLog(globalThis.localStorage, 'synthetic').read();
        assert.equal(entries.length, 1);
        assert.match(
            entries[0],
            /\| Editing session \| notes\/synthetic\.md\n    created   \(absent\) → .*\n    updated   \(absent\) → .*\n    revision  \(absent\) → 0$/,
        );
        assert.ok(!entries[0].includes('changed'));
        assert.deepEqual(createActivityLog(globalThis.localStorage, 'other').read(), []);
        for (let i = 0; i < ACTIVITY_LOG_LIMIT; i++) f.api.activityLog.record(String(i));
        assert.equal(f.api.activityLog.read().length, ACTIVITY_LOG_LIMIT);
        assert.equal(f.api.activityLog.read()[0], '0');
    });
});

test('activity log identifies a file change first detected by the startup scan', async () =>
{
    await fixture(async (f) =>
    {
        f.api.activityLog = createActivityLog(globalThis.localStorage, 'startup');
        await f.complete();
        await f.end();
        f.setDisk(note('changed while closed'));
        f.setContent(f.disk());
        f.app.vault.getMarkdownFiles = () => [f.view.file];
        f.start();
        f.setMode('preview');
        let entries = [];
        for (let attempt = 0; attempt < 30 && entries.length === 0; attempt++) {
            await wait(100);
            entries = f.api.activityLog.read();
        }
        assert.equal(entries.length, 1);
        assert.match(
            entries[0],
            /File change detected at startup \| notes\/synthetic\.md\n    updated +.*\n    revision  1 +→ 2$/,
        );
    });
});

test('external writes to an open note produce a file-change log entry when the session completes', async () =>
{
    await fixture(async (f) =>
    {
        f.api.fileChangeDelayMs = 20;
        f.api.activityLog = createActivityLog(globalThis.localStorage, 'external');
        await f.complete();
        for (const body of ['outside edit one', 'outside edit two']) {
            f.setDisk(note(body));
            f.setContent(f.disk());
            await f.callbacks.get('vault:modify')(f.view.file);
        }
        assert.match(f.api.activityLog.read()[0], /File change pending/);
        f.setMode('preview');
        await wait(250);
        const entries = f.api.activityLog.read();
        assert.equal(entries.length, 2);
        assert.match(
            entries[1],
            /File change detected \| notes\/synthetic\.md\n    updated +.*\n    revision  1 +→ 2$/,
        );
    });
});

test('a second device receiving text then updated properties never writes its own stamp', async () =>
{
    await fixture(async (f) =>
    {
        f.api.externalChanges = 'while-open';
        f.api.activityLog = createActivityLog(globalThis.localStorage, 'receiver');
        await f.complete();
        f.setMode('preview');
        const incoming = note('remote edit');
        f.setDisk(incoming);
        f.setContent(incoming);
        await f.callbacks.get('vault:modify')(f.view.file);
        assert.equal(f.writes(), 0);
        assert.equal(f.pending().length, 1);
        assert.match(f.api.activityLog.read()[0], /Waiting 5s/);
        const stamped = incoming.replace('"revision":1', '"revision":2')
            .replace('"updated":"2020-01-01"', '"updated":"2026-01-01"');
        f.setDisk(stamped);
        f.setContent(stamped);
        await f.callbacks.get('vault:modify')(f.view.file);
        assert.equal(f.pending().length, 0);
        assert.equal(f.writes(), 0);
        assert.equal(f.disk(), stamped);
        assert.match(f.api.activityLog.read()[1], /Incoming metadata accepted/);
    });
});

test('a local editor session takes precedence over a pending file observation', async () =>
{
    await fixture(async (f) =>
    {
        await f.complete();
        f.setDisk(note('initial file change'));
        f.setContent(f.disk());
        await f.callbacks.get('vault:modify')(f.view.file);
        f.edit(note('local edit'));
        await f.view.save();
        f.setMode('preview');
        await wait(220);
        assert.equal(f.writes(), 1);
        assert.equal(JSON.parse(info(f.disk()).frontmatter).revision, 2);
        assert.ok(f.disk().endsWith('local edit'));
    });
});

test('a concurrent merge preserves the editor journal and reports pending work across restart', async () =>
{
    await fixture(async (f) =>
    {
        f.api.activityLog = createActivityLog(globalThis.localStorage, 'merge');
        await f.complete();
        f.edit(note('local edit'));
        await f.view.save();
        const merged = note('local edit and incoming text').replace('"revision":1', '"revision":2');
        f.setDisk(merged);
        f.setContent(merged);
        await f.callbacks.get('vault:modify')(f.view.file);
        const summary = await f.complete();
        assert.deepEqual(summary, { updated: 0, pending: [f.view.file.path] });
        assert.equal(f.disk(), merged);
        assert.equal(f.writes(), 0);
        await f.end();
        f.start();
        await f.complete();
        assert.equal(f.pending().length, 1);
        assert.equal(f.writes(), 0);
        const entries = f.api.activityLog.read();
        assert.equal(entries.filter(entry => entry.includes('Session deferred')).length, 1);
        assert.ok(entries.every(entry => !entry.includes('local edit')));
        f.edit(merged + ' reviewed');
        await f.view.save();
        assert.deepEqual(await f.complete(), { updated: 1, pending: [] });
        assert.equal(JSON.parse(info(f.disk()).frontmatter).revision, 3);
        assert.ok(f.disk().endsWith('local edit and incoming text reviewed'));
    });
});

test('existing activity entries display the reason first and details on an indented line', () =>
{
    const legacy = '2026-12-03T18:00:37.267Z | notes/Test.md | Editing session: revision 1 to 2';
    const formatted =
        '2026-12-03T18:00:37.267Z | Editing session | notes/Test.md\n    revision 1 to 2';
    assert.equal(formatActivityEntry(legacy), formatted);
    assert.equal(formatActivityEntry(formatted), formatted);
    const header = '2026-12-03T18:00:37.267Z | Editing session | notes/Test.md';
    const previous = header + '\n    updated 2026-12-02 → 2026-12-03; revision 4 → 5';
    const aligned = header +
        '\n    updated   2026-12-02 → 2026-12-03\n    revision  4          → 5';
    assert.equal(formatActivityEntry(previous), aligned);
    assert.equal(formatActivityEntry(aligned), aligned);
});

test('external change modes distinguish startup catch-up from live file changes', async () =>
{
    for (
        const [mode, startupWrites, liveWrites] of [
            ['always', 1, 1],
            ['while-open', 0, 1],
            ['never', 0, 0],
        ]
    ) {
        await fixture(async (f) =>
        {
            f.api.externalChanges = mode;
            await f.complete();
            await f.end();
            f.setDisk(note('changed while closed'));
            f.setContent(f.disk());
            let resolveScan;
            const scanStarted = new Promise((resolve) =>
            {
                resolveScan = resolve;
            });
            f.app.vault.getMarkdownFiles = () =>
            {
                resolveScan();
                return [f.view.file];
            };
            f.start();
            f.setMode('preview');
            await scanStarted;
            await f.complete();
            assert.equal(f.writes(), startupWrites, mode);

            f.setDisk(f.disk().replace('changed while closed', 'changed while open'));
            f.setContent(f.disk());
            f.api.fileChangeDelayMs = 20;
            await f.callbacks.get('vault:modify')(f.view.file);
            await wait(60);
            assert.equal(f.writes(), startupWrites + liveWrites, mode);
        });
    }
});

test('a pulled note reported before the startup scan keeps both fields until a live edit', async () =>
{
    await fixture(async (f) =>
    {
        f.api.externalChanges = 'while-open';
        await f.complete();
        await f.end();
        const pulled = note('pulled while closed');
        f.setDisk(pulled);
        f.setContent(pulled);
        f.start();
        f.setMode('preview');
        await f.callbacks.get('vault:modify')(f.view.file);
        await f.complete();
        assert.equal(f.writes(), 0);
        assert.equal(f.disk(), pulled);

        f.setDisk(note('changed while open'));
        f.setContent(f.disk());
        await f.callbacks.get('vault:modify')(f.view.file);
        await f.complete();
        assert.equal(f.writes(), 1);
        assert.equal(JSON.parse(info(f.disk()).frontmatter).revision, 2);
    });
});

test('desktop quit before the scan skips a pull but completes a live property edit', async () =>
{
    for (const editWhileOpen of [false, true]) {
        await fixture(async (f) =>
        {
            f.api.Platform.isMobile = false;
            f.api.externalChanges = 'while-open';
            await f.complete();
            await f.end();
            const pulled = note('pulled while closed');
            f.setDisk(pulled);
            f.setContent(pulled);
            f.start();
            if (editWhileOpen) {
                f.setDisk(pulled.replace('"revision":1', '"revision":1,"tags":["from-bases"]'));
                f.setContent(f.disk());
            }
            const tasks = new QuitTasks();
            f.callbacks.get('workspace:quit')(tasks);
            await tasks.promise();
            const metadata = JSON.parse(info(f.disk()).frontmatter);
            assert.equal(f.writes(), editWhileOpen ? 1 : 0);
            assert.equal(metadata.revision, editWhileOpen ? 2 : 1);
            if (editWhileOpen) {
                assert.deepEqual(metadata.tags, ['from-bases']);
                assert.notEqual(metadata.updated, '2020-01-01');
            } else {
                assert.equal(f.disk(), pulled);
            }
        });
    }
});

test('Never still recovers an editor session saved just before mobile quit', async () =>
{
    await fixture(async (f) =>
    {
        f.api.externalChanges = 'never';
        await f.complete();
        f.edit();
        await f.view.save();
        const tasks = [];
        f.callbacks.get('workspace:quit')({ add: (fn) => tasks.push(fn()) });
        await Promise.all(tasks);
        assert.equal(f.writes(), 0);
        await f.end();
        f.start();
        await f.complete();
        assert.equal(f.writes(), 1);
        assert.equal(JSON.parse(info(f.disk()).frontmatter).revision, 2);
        assert.ok(f.disk().endsWith('edited body must survive'));
        await f.end();
        f.start();
        await f.complete();
        assert.equal(f.writes(), 1);
    });
});

test('immediate typing and undo preserve an eligible external change before the startup scan', async () =>
{
    for (const [mode, expectedWrites] of [['always', 1], ['while-open', 0], ['never', 0]]) {
        await fixture(async (f) =>
        {
            f.api.externalChanges = mode;
            f.api.activityLog = createActivityLog(globalThis.localStorage, 'startup-typing');
            await f.complete();
            await f.end();
            f.setDisk(note('externally edited'));
            f.setContent(f.disk());
            f.start();
            const baselineInEditor = f.disk();
            f.edit(baselineInEditor + ' typed');
            f.edit(baselineInEditor);
            await f.view.save();
            const tasks = [];
            f.callbacks.get('workspace:quit')({ add: (fn) => tasks.push(fn()) });
            await Promise.all(tasks);
            assert.equal(f.writes(), 0);
            await f.end();
            f.start();
            await f.complete();
            assert.equal(f.writes(), expectedWrites, mode);
            assert.ok(f.disk().endsWith('externally edited'));
            if (expectedWrites)
                assert.match(f.api.activityLog.read()[0], /\| File change detected \|/);
        });
    }
});

test('immediate typing and the preceding external change complete in one revision', async () =>
{
    await fixture(async (f) =>
    {
        f.api.externalChanges = 'always';
        f.api.activityLog = createActivityLog(globalThis.localStorage, 'startup-typing');
        await f.complete();
        await f.end();
        f.setDisk(note('externally edited'));
        f.setContent(f.disk());
        f.start();
        f.edit(f.disk() + ' and edited in Obsidian');
        await f.view.save();
        await f.complete();
        assert.equal(f.writes(), 1);
        assert.equal(JSON.parse(info(f.disk()).frontmatter).revision, 2);
        assert.match(f.api.activityLog.read()[0], /\| Editing session and file change \|/);
    });
});
