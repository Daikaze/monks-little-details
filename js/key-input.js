import { draftRule, effectKeys, searchKeys } from "./effect-keys.js";
import { validKey } from "./status-rules.js";

const bound = new WeakSet();
const selections = new WeakMap();
let counter = 0;
let descriptions = true;

export function readEffectKey(input, previous) {
    return draftRule(input.value, selections.get(input) ?? previous);
}

// Bind after Foundry renders each form. A field owns its popup, so dismissing or
// re-rendering a dialog also removes its list without any global key handlers.
export function bindEffectKeys(root) {
    let catalog;
    for (const input of root?.querySelectorAll("[data-mld-key]") ?? []) {
        if (bound.has(input)) continue;
        bound.add(input);
        attach(input, () => catalog ??= effectKeys());
    }
}

function attach(input, getCatalog) {
    const doc = input.ownerDocument;
    const win = doc.defaultView;
    const id = "mld-results-" + (++counter);
    const popup = doc.createElement("div");
    popup.className = "mld-suggestions";
    popup.setAttribute("popover", "manual");
    const list = doc.createElement("div");
    list.className = "mld-key-list";
    list.id = id;
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Effect keys");
    const bar = doc.createElement("div");
    bar.className = "mld-key-tools";
    function tool(label) {
        const button = doc.createElement("button");
        button.type = "button";
        button.tabIndex = -1;
        button.textContent = label;
        bar.append(button);
        return button;
    }
    const expand = tool("Full Browser");
    const describe = tool("Descriptions");
    popup.append(list, bar);
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    let matches = [], active = -1, expanded = false;

    function close() {
        popup.remove();
        input.setAttribute("aria-expanded", "false");
        input.removeAttribute("aria-controls");
        input.removeAttribute("aria-activedescendant");
        expanded = false;
        active = -1;
    }

    function position() {
        const rect = input.getBoundingClientRect();
        const width = Math.min(win.innerWidth - 20, Math.max(rect.width, expanded ? 570 : 410));
        const above = rect.top - 14;
        const below = win.innerHeight - rect.bottom - 14;
        const up = below < 245 && above > below;
        popup.style.width = width + "px";
        popup.style.left = Math.max(10, Math.min(rect.left, win.innerWidth - width - 10)) + "px";
        popup.style.maxHeight = Math.max(90, Math.min(up ? above : below, expanded ? 530 : 310)) + "px";
        popup.style.top = up ? "auto" : (rect.bottom + 4) + "px";
        popup.style.bottom = up ? (win.innerHeight - rect.top + 4) + "px" : "auto";
    }

    function highlight(index) {
        list.children[active]?.setAttribute("aria-selected", "false");
        active = index;
        const option = list.children[active];
        if (!option) return;
        option.setAttribute("aria-selected", "true");
        input.setAttribute("aria-activedescendant", option.id);
        option.scrollIntoView?.({ block: "nearest" });
    }

    function show() {
        const rows = searchKeys(getCatalog(), expanded ? "" : input.value);
        matches = expanded ? rows : rows.slice(0, 60);
        active = -1;
        input.removeAttribute("aria-activedescendant");
        list.replaceChildren();
        const fragment = doc.createDocumentFragment();
        matches.forEach((rule, index) => {
            const item = doc.createElement("div");
            item.id = id + "-" + index;
            item.setAttribute("role", "option");
            item.setAttribute("aria-selected", "false");
            item.dataset.index = String(index);
            const key = doc.createElement("span");
            key.textContent = rule.key;
            item.append(key);
            if ((descriptions && rule.label) || rule.key === "system.attributes.movement.walk") {
                const help = doc.createElement("small");
                help.textContent = rule.label;
                item.append(help);
            }
            fragment.append(item);
        });
        if (!matches.length) {
            const empty = doc.createElement("div");
            empty.className = "mld-key-empty";
            empty.textContent = "No matches. You can still enter a full key.";
            fragment.append(empty);
        }
        list.append(fragment);
        list.scrollTop = 0;
        expand.textContent = expanded ? "Back to matches" : "Full Browser";
        expand.setAttribute("aria-pressed", String(expanded));
        describe.setAttribute("aria-pressed", String(descriptions));
        if (!popup.parentNode) {
            input.parentElement.append(popup);
            if (popup.isConnected && popup.showPopover) popup.showPopover();
        }
        position();
        input.setAttribute("aria-expanded", "true");
        input.setAttribute("aria-controls", id);
    }

    function choose(index) {
        const match = matches[index];
        if (!match) return;
        const original = input.getAttribute("value") || "";
        input.value = match.key;
        selections.set(input, match);
        const row = input.closest(".mld-rule");
        if (row) {
            const mode = row.querySelector("select");
            const value = row.querySelector('input[name$=".value"]');
            // The movement presets use the same path. The selected mode and value
            // distinguish a speed multiplier from a bonus or a zero override.
            const speedPreset = match.key === "system.attributes.movement.walk";
            if (speedPreset || !original || match.key.startsWith("flags.midi-qol.")) {
                const option = Array.from(mode.options).find(entry => entry.value === match.type);
                if (option) option.selected = true;
            }
            if (speedPreset || (!original && (!value.value || value.value === value.defaultValue))) value.value = match.value;
        }
        close();
        input.focus();
        input.dispatchEvent(new win.Event("change", { bubbles: true }));
    }

    // Keep focus on the combobox until a choice is committed, including in modal dialogs.
    popup.addEventListener("mousedown", event => event.preventDefault());
    popup.addEventListener("click", event => {
        event.stopPropagation();
        const option = event.target.closest('[role="option"]');
        if (option) choose(Number(option.dataset.index));
        else if (event.target === expand) { expanded = !expanded; show(); }
        else if (event.target === describe) { descriptions = !descriptions; show(); }
    });
    input.addEventListener("input", () => {
        selections.delete(input);
        expanded = false;
        if (input.value.trim()) show();
        else close();
    });
    input.addEventListener("click", () => { if (!popup.parentNode) show(); });
    input.addEventListener("blur", close);
    input.addEventListener("keydown", event => {
        if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
        const key = event.key;
        const arrow = key === "ArrowDown" || key === "ArrowUp";
        if (!popup.parentNode && !arrow) return;
        if (key === "Tab") {
            if (active >= 0) choose(active);
            else close();
            return;
        }
        if (!arrow && key !== "Enter" && key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        if (key === "Escape") return close();
        if (key === "Enter") {
            if (active >= 0) choose(active);
            else if (matches.length && !validKey(input.value.trim())) choose(0);
            else close();
            return;
        }
        if (!popup.parentNode) show();
        if (matches.length) {
            const step = key === "ArrowDown" ? 1 : -1;
            const next = active < 0 && step < 0 ? matches.length - 1 : (active + step + matches.length) % matches.length;
            highlight(next);
        }
    }, true);
}
