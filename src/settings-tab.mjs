import { Notice, PluginSettingTab } from 'obsidian';
import { normalizeSettings } from './settings.mjs';

const PROPERTY_DESCRIPTION =
    'A top-level frontmatter property name. Existing properties are not renamed automatically.';

function withControlValue(settings, key, value)
{
    if (key in settings.properties) {
        return { ...settings, properties: { ...settings.properties, [key]: value } };
    }
    if (key === 'excludedFolders') {
        return { ...settings, excludedFolders: value.split(/\r?\n/) };
    }
    return { ...settings, [key]: value };
}

/** Keep changes together so a session never finishes under partially edited rules. */
export class RevisionMarksSettingsTab extends PluginSettingTab
{
    draft = null;
    savingDraft = null;

    getControlValue(key)
    {
        const settings = this.draft ?? this.savingDraft ?? this.plugin.settings;
        if (key in settings.properties) return settings.properties[key];
        if (key === 'excludedFolders') return settings.excludedFolders.join('\n');
        return settings[key];
    }

    setControlValue(key, value)
    {
        this.draft = withControlValue(
            this.draft ?? this.savingDraft ?? this.plugin.settings,
            key,
            value,
        );
        if (key === 'revisionMode') this.refreshDomState();
    }

    validate(key, value)
    {
        try {
            normalizeSettings(
                withControlValue(
                    this.draft ?? this.savingDraft ?? this.plugin.settings,
                    key,
                    value,
                ),
            );
        } catch (error) {
            return error.message;
        }
    }

    getSettingDefinitions()
    {
        const disabled = () => this.getControlValue('revisionMode') === 'off';
        const property = (key, name) => ({
            name,
            desc: PROPERTY_DESCRIPTION,
            control: {
                type: 'text',
                key,
                disabled: key === 'revision' ? disabled : false,
                validate: (value) => this.validate(key, value),
            },
        });
        return [
            {
                type: 'group',
                items: [{
                    name: 'Track editing sessions, not autosaves',
                    desc:
                        'Timestamps and optional revision counts update when you leave, switch to reading view or explicitly save a note.\n' +
                        'Unchanged content and complete undo produce no update. Settings are saved when you leave this tab.',
                }],
            },
            {
                type: 'group',
                items: [
                    property('created', 'Created property'),
                    property('updated', 'Updated property'),
                ],
            },
            {
                type: 'group',
                heading: 'Revision tracking',
                items: [
                    {
                        name: 'Mode',
                        desc:
                            'Off updates timestamps only and preserves existing revision values. Counter adds one per changed session.',
                        control: {
                            type: 'dropdown',
                            key: 'revisionMode',
                            options: { off: 'Off', counter: 'Counter' },
                        },
                    },
                    property('revision', 'Revision property'),
                    {
                        name: 'Initial revision',
                        desc:
                            'Starting value for newly created notes. Subsequent content edits add one. Missing counters on existing notes use this value on their next completed change.',
                        control: {
                            type: 'number',
                            key: 'initialRevision',
                            min: 0,
                            max: Number.MAX_SAFE_INTEGER - 1,
                            step: 1,
                            disabled,
                            validate: (value) => this.validate('initialRevision', value),
                        },
                    },
                    {
                        name: 'Count file renames as revisions',
                        desc:
                            'Includes file renames and moves in the editing session. Folder renames do not create revisions.',
                        control: { type: 'toggle', key: 'countRenames', disabled },
                    },
                    {
                        name: 'Count automatic link updates as revisions',
                        desc:
                            'Off updates only the timestamp for confirmed automatic link rewrites. Additional content edits and uncertain attribution still count.',
                        control: { type: 'toggle', key: 'countLinkUpdates', disabled },
                    },
                ],
            },
            {
                type: 'group',
                cls: 'revision-marks-settings',
                items: [
                    {
                        name: 'External changes',
                        desc:
                            'Applies across this vault. The default skips changes already present at startup. Live changes can include edits through Tasks, Bases and Properties as well as sync. Recorded editing sessions are recovered in every mode.',
                        control: {
                            type: 'dropdown',
                            key: 'externalChanges',
                            options: {
                                always: 'Always track',
                                'while-open': 'Track only while Obsidian is open',
                                never: 'Never track',
                            },
                        },
                    },
                    {
                        name: 'Excluded folders',
                        desc:
                            'One folder per line, including its subfolders. Use **/_assets/ for that folder at any depth. Hidden/system folders are always ignored.',
                        control: {
                            type: 'textarea',
                            key: 'excludedFolders',
                            rows: 8,
                            validate: (value) => this.validate('excludedFolders', value),
                        },
                    },
                    {
                        name: 'Activity log',
                        desc:
                            'View recent updates, deferred changes and sync decisions on this device.',
                        render: (setting) =>
                        {
                            setting.addButton((button) =>
                            {
                                button.setButtonText('Show activity log');
                                button.onClick(() => this.plugin.showActivityLog());
                            });
                        },
                    },
                ],
            },
        ];
    }

    async hide()
    {
        const draft = this.draft;
        this.draft = null;
        if (!draft) return;
        let settings;
        try {
            settings = normalizeSettings(draft);
            if (
                JSON.stringify(settings) !==
                JSON.stringify(this.savingDraft ?? this.plugin.settings)
            ) {
                this.savingDraft = settings;
                await this.plugin.applySettings(settings);
            }
        } catch (error) {
            new Notice('Revision Marks could not apply settings. ' + error.message, 10000);
        } finally {
            if (this.savingDraft === settings) this.savingDraft = null;
        }
    }
}
