import { Notice, PluginSettingTab, SettingGroup } from 'obsidian';
import { DEFAULT_SETTINGS } from './settings.mjs';

const PROPERTY_DESCRIPTION =
    'A top-level frontmatter property name. Existing properties are not renamed automatically.';
const REVISION_MODES = { off: 'Off', counter: 'Counter' };
const EXTERNAL_CHANGE_MODES = {
    always: 'Always track',
    'while-open': 'Track only while Obsidian is open',
    never: 'Never track',
};

/** Apply the draft when the user leaves this settings tab. */
export class RevisionMarksSettingsTab extends PluginSettingTab
{
    draft = null;
    initialDraft = null;
    savingDraft = null;
    revisionNameInput = null;
    renameToggle = null;
    linkUpdateToggle = null;
    initialRevisionInput = null;

    display()
    {
        this.containerEl.empty();
        this.containerEl.addClass('revision-marks-settings');
        if (!this.draft) {
            const settings = this.savingDraft ?? this.plugin.settings;
            this.draft = {
                ...settings,
                excludedFolders: [...settings.excludedFolders],
                properties: { ...settings.properties },
            };
            this.initialDraft = JSON.stringify(this.draft);
        }
        this.revisionNameInput = null;
        this.renameToggle = null;
        this.linkUpdateToggle = null;
        this.initialRevisionInput = null;

        this.renderIntroduction();
        this.renderTimestampSettings();
        this.renderRevisionSettings();
        this.renderGeneralSettings();
    }

    renderIntroduction()
    {
        new SettingGroup(this.containerEl).addSetting((setting) =>
        {
            setting.setName('Track editing sessions, not autosaves');
            setting.setDesc(
                'Timestamps and optional revision counts update when you leave, switch to reading view or explicitly save a note.\n' +
                    'Unchanged content and complete undo produce no update. Settings are saved when you leave this tab.',
            );
        });
    }

    renderTimestampSettings()
    {
        const group = new SettingGroup(this.containerEl);
        group.addSetting((setting) =>
            this.renderPropertyName(setting, 'created', 'Created property')
        );
        group.addSetting((setting) =>
            this.renderPropertyName(setting, 'updated', 'Updated property')
        );
    }

    renderRevisionSettings()
    {
        const group = new SettingGroup(this.containerEl).setHeading('Revision tracking');
        group.addSetting((setting) => this.renderRevisionMode(setting));
        group.addSetting((setting) =>
            this.renderPropertyName(setting, 'revision', 'Revision property')
        );
        group.addSetting((setting) => this.renderInitialRevision(setting));
        group.addSetting((setting) => this.renderRenameSetting(setting));
        group.addSetting((setting) => this.renderLinkUpdateSetting(setting));
    }

    renderRenameSetting(setting)
    {
        setting.setName('Count file renames as revisions');
        setting.setDesc(
            'Includes file renames and moves in the editing session. Folder renames do not create revisions.\n' +
                `Default: ${DEFAULT_SETTINGS.countRenames ? 'On' : 'Off'}.`,
        );
        setting.addToggle((toggle) =>
        {
            this.renameToggle = toggle;
            toggle.setValue(this.draft.countRenames);
            toggle.setDisabled(this.draft.revisionMode === 'off');
            toggle.onChange((value) =>
            {
                this.draft.countRenames = value;
            });
        });
    }

    renderInitialRevision(setting)
    {
        setting.setName('Initial revision');
        setting.setDesc(
            'Starting value for newly created notes. Subsequent content edits add one. Missing counters on existing notes use this value on their next completed change.\n' +
                `Default: ${DEFAULT_SETTINGS.initialRevision}.`,
        );
        setting.addText((input) =>
        {
            this.initialRevisionInput = input;
            input.setValue(String(this.draft.initialRevision));
            input.setDisabled(this.draft.revisionMode === 'off');
            input.onChange((value) =>
            {
                this.draft.initialRevision = /^\d+$/.test(value.trim()) ?
                    Number(value.trim()) :
                    NaN;
            });
        });
    }

    renderLinkUpdateSetting(setting)
    {
        setting.setName('Count automatic link updates as revisions');
        setting.setDesc(
            'Off updates only the timestamp for confirmed automatic link rewrites. Additional content edits and uncertain attribution still count.\n' +
                `Default: ${DEFAULT_SETTINGS.countLinkUpdates ? 'On' : 'Off'}.`,
        );
        setting.addToggle((toggle) =>
        {
            this.linkUpdateToggle = toggle;
            toggle.setValue(this.draft.countLinkUpdates);
            toggle.setDisabled(this.draft.revisionMode === 'off');
            toggle.onChange((value) =>
            {
                this.draft.countLinkUpdates = value;
            });
        });
    }

    renderRevisionMode(setting)
    {
        setting.setName('Mode');
        setting.setDesc(
            `• ${REVISION_MODES.off} — Update timestamps only and keep existing revision values.\n` +
                `• ${REVISION_MODES.counter} — Add one revision per changed session.\n` +
                `Default: ${REVISION_MODES[DEFAULT_SETTINGS.revisionMode]}.`,
        );
        setting.addDropdown((dropdown) =>
        {
            for (const [key, label] of Object.entries(REVISION_MODES))
                dropdown.addOption(key, label);
            dropdown.setValue(this.draft.revisionMode);
            dropdown.onChange((value) =>
            {
                this.draft.revisionMode = value;
                this.revisionNameInput?.setDisabled(value === 'off');
                this.renameToggle?.setDisabled(value === 'off');
                this.linkUpdateToggle?.setDisabled(value === 'off');
                this.initialRevisionInput?.setDisabled(value === 'off');
            });
        });
    }

    renderPropertyName(setting, role, label)
    {
        setting.setName(label);
        setting.setDesc(`${PROPERTY_DESCRIPTION}\nDefault: ${DEFAULT_SETTINGS.properties[role]}.`);
        setting.addText((input) =>
        {
            input.setValue(this.draft.properties[role]);
            input.onChange((value) =>
            {
                this.draft.properties[role] = value;
            });
            if (role === 'revision') {
                this.revisionNameInput = input;
                input.setDisabled(this.draft.revisionMode === 'off');
            }
        });
    }

    renderGeneralSettings()
    {
        const group = new SettingGroup(this.containerEl);
        group.addSetting((setting) =>
        {
            setting.setDesc(
                'Obsidian reports some edits through Tasks, Bases and Properties in the same way as changes from sync tools. These settings apply across the vault. Recorded editing sessions are recovered in every mode.',
            );
        });
        group.addSetting((setting) => this.renderExternalChanges(setting));
        group.addSetting((setting) => this.renderExcludedFolders(setting));
        group.addSetting((setting) => this.renderActivityLog(setting));
    }

    renderExternalChanges(setting)
    {
        setting.setName('External changes');
        setting.setDesc(
            `• ${EXTERNAL_CHANGE_MODES.always} — Track file changes at startup and while Obsidian is open.\n` +
                `• ${
                    EXTERNAL_CHANGE_MODES['while-open']
                } — Skip changes already present at startup.\n` +
                `• ${EXTERNAL_CHANGE_MODES.never} — Skip file changes of unknown origin.\n` +
                `Default: ${EXTERNAL_CHANGE_MODES[DEFAULT_SETTINGS.externalChanges]}.`,
        );
        setting.addDropdown((dropdown) =>
        {
            for (const [key, label] of Object.entries(EXTERNAL_CHANGE_MODES)) {
                dropdown.addOption(key, label);
            }
            dropdown.setValue(this.draft.externalChanges);
            dropdown.onChange((value) =>
            {
                this.draft.externalChanges = value;
            });
        });
    }

    renderExcludedFolders(setting)
    {
        setting.setName('Excluded folders');
        setting.setDesc(
            'One folder per line, including its subfolders. Use **/_assets/ for that folder at any depth. Hidden/system folders are always ignored.\n' +
                'Default: empty unless Obsidian uses a dedicated attachment folder. Setup adds that folder automatically.',
        );
        setting.addTextArea((input) =>
        {
            input.setValue(this.draft.excludedFolders.join('\n'));
            input.onChange((value) =>
            {
                this.draft.excludedFolders = value
                    .split(/\r?\n/)
                    .map((line) => line.trim())
                    .filter(Boolean);
            });
        });
    }

    renderActivityLog(setting)
    {
        setting.setName('Activity log');
        setting.setDesc('View recent updates, deferred changes and sync decisions on this device.');
        setting.addButton((button) =>
        {
            button.setButtonText('Show activity log');
            button.onClick(() => this.plugin.showActivityLog());
        });
    }

    async hide()
    {
        const draft = this.draft;
        const changed = draft && JSON.stringify(draft) !== this.initialDraft;
        this.draft = null;
        this.initialDraft = null;
        if (!changed) return;

        this.savingDraft = draft;
        try {
            await this.plugin.applySettings(draft);
        } catch (error) {
            new Notice(`Revision Marks could not save settings: ${error.message}`, 10000);
        } finally {
            if (this.savingDraft === draft) this.savingDraft = null;
        }
    }
}
