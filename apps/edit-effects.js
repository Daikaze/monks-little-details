import { MonksLittleDetails, log, setting, i18n } from '../monks-little-details.js';
const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api

export class EditEffects extends HandlebarsApplicationMixin(ApplicationV2) {
    constructor(object, options) {
        super(object, options);

        this.effects = foundry.utils.duplicate(setting("additional-effects") ?? []);
    }

    static DEFAULT_OPTIONS = {
        id: "edit-effects",
        tag: "form",
        classes: ["edit-effects", "monks-little-details"],
        window: {
            contentClasses: ["standard-form"],
            icon: "fa-solid fa-align-justify",
            resizable: false,
            title: "MonksLittleDetails.EditEffects",
        },
        actions: {
            reset: EditEffects.resetEffects,
            addEffect: EditEffects.addEffect,
            deleteEffect: EditEffects.removeEffect,
        },
        form: {
            closeOnSubmit: true,
            handler: EditEffects.onSubmitDocumentForm
        },
        position: {
            width: 800
        }
    };

    static PARTS = {
        main: {
            root: true,
            template: "modules/monks-little-details/templates/edit-effects.html",
            scrollable: [".effects-list"]
        }
    };

    async _prepareContext(options) {
        const context = await super._prepareContext(options);

        context.effects = this.effects;

        return context;
    }

    static async onSubmitDocumentForm(event, form, formData, options = {}) {
        this._update();
        const data = MonksLittleDetails.normalizeAdditionalEffects(this.effects);
        await game.settings.set('monks-little-details', 'additional-effects', data);
        MonksLittleDetails.syncAdditionalEffects(data);
        ui.notifications.info("Additional statuses saved. Existing system statuses are preserved.");
        this.submitting = true;
    }

    _update() {
        const form = this.form;
        const formData = new foundry.applications.ux.FormDataExtended(form);

        const previous = new Map(this.effects.map(effect => [effect.id, effect]));
        this.effects = Object.values(foundry.utils.expandObject(formData.object)?.effects || {}).map(effect => ({
            ...previous.get(effect.id), ...effect
        }));
    }

    static resetEffects() {
        this.effects = foundry.utils.duplicate(game.settings.settings.get('monks-little-details.additional-effects').default);
        this.render(true);
    }

    static async addEffect(event) {
        let data = {
            fields: {
                id: new foundry.data.fields.StringField({
                    label: "Effect Id",
                }, { name: "id" }),
                name: new foundry.data.fields.StringField({
                    label: "Name",
                }, { name: "name" }),
                img: new foundry.data.fields.FilePathField({
                    initial: "",
                    categories: ["IMAGE"],
                    label: "Image",
                }, { name: "img" })
            }
        }
        let content = await foundry.applications.handlebars.renderTemplate("modules/monks-little-details/templates/add-effect.hbs", data);
        foundry.applications.api.DialogV2.wait({
            id: "add-effect-dialog",
            window: {
                title: `Add Effect`,
            },
            position: {
                width: 400
            },
            content,
            buttons: [{
                action: "automatic",
                label: "Save",
                icon: "far fa-save",
                callback: async (event, button) => {
                    let form = $(button.form);

                    let id = form.find("input[name='id']").val();
                    let name = form.find("input[name='name']").val();

                    const img = button.form.querySelector("[name='img']")?.value ?? "";
                    this._update();
                    id = String(id ?? "").trim();
                    name = String(name ?? "").trim();
                    if (!id || !name || Object.hasOwn(Object.prototype, id) || this.effects.some(effect => effect.id === id)) {
                        ui.notifications.warn("Enter a unique effect ID and name.");
                        return;
                    }
                    if (MonksLittleDetails.statusConfig(id) && !MonksLittleDetails._addedStatuses.has(id)) {
                        ui.notifications.warn("That ID belongs to an existing status. Choose another ID.");
                        return;
                    }
                    this.effects.push({ id, name, img });
                    this.render(true);
                },
                default: true
            }],
        });
    }

    static removeEffect(event) {
        this._update();
        let effectId = event.target.closest('li.effect')?.dataset.effectId;
        if (!effectId) return;
        this.effects = this.effects.filter(effect => effect.id !== effectId);
        this.render(true);
    }
}
