/* MagicMirror Module: MMM-Bring — MMM-Bring.js (frontend)
 *
 * Pure display: sends its config once and renders whatever the backend delivers.
 * Fork by Dr. Ralf Korell — original by David Werth.
 *
 * # Modified: 2026-07-06 21:41 - v2.0.0: pure-display frontend, useSections render, batch mutate.
 * # Modified: 2026-07-06 22:44 - QA: register dropdown-close listener once (no leak); list names via textContent.
 * # Modified: 2026-07-06 23:06 - QA2: set background via style.backgroundColor; strict equality.
 * # Modified: 2026-07-07 10:28 - v2.1.0: showCount title indicator; customTitle count now follows showCount.
 *
 * --- Local modifications (Marco) -------------------------------------------
 * # Modified: 2026-07-26 - Port of the soldatino13 fork customizations:
 *   1) module stays visible on an empty list when useKeyboard is on (add button
 *      remains reachable on a touch mirror),
 *   2) placeholder text for the empty list (config emptyListText / i18n EMPTY_LIST),
 *   3) dropdown arrow U+2BC6 -> U+25BC (renders reliably in the mirror font).
 * # Modified: 2026-08-31 - optimistic UI on item clicks (local move + pending mark,
 *   rollback on MUTATE_FAILED) and a built-in add-item modal with catalog
 *   suggestions, replacing the MMM-Keyboard notification round trip.
 * # Modified: 2026-09-01 - suggestion matching: symmetric ß/ss handling; the modal now
 *   opens pre-filled (recently bought first) so it is usable without a keyboard.
 * # Modified: 2026-09-01 - built-in on-screen keyboard in the add modal (a mirror has no
 *   hardware keyboard and Electron shows no OS one), side selectable via keyboardPosition
 *   and flippable at runtime; optimistic add; pending ops survive a stale poll.
 * # Modified: 2026-09-01 - fastInterval config (backend change probe) so an edit made in the
 *   phone app shows up within seconds; optimistic add detaches the item first (a re-buy from
 *   "recently" appeared twice with showLatestItems on).
 * ---------------------------------------------------------------------------
 */
/*jshint esversion: 6 */

// A pending item is un-marked at the latest after this long, so a lost LIST_DATA
// (e.g. the confirming poll failed) can never leave a card permanently untappable.
const BRING_PENDING_TIMEOUT = 15 * 1000;
// Suggestion rows shown in the add-item modal.
const BRING_MAX_SUGGESTIONS = 8;
// How often an optimistic change may be re-applied over a payload that still contradicts it
// before we accept the server's version (guards against an endless refresh loop).
const BRING_PENDING_MAX_REAPPLY = 4;
// Rate limit + delay for the extra refresh we ask for while a change is still unconfirmed.
const BRING_REFRESH_MIN_GAP = 3 * 1000;
const BRING_REFRESH_DELAY = 2500;

// On-screen keyboard layouts. Rows are plain strings, one character per key; the action row
// (space / backspace / accept) is appended by buildKeyboard().
const BRING_KEY_ROWS = {
    qwertz: ["1234567890", "qwertzuiop\u00fc", "asdfghjkl\u00f6\u00e4", "yxcvbnm\u00df-"],
    qwerty: ["1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm-"]
};

Module.register("MMM-Bring", {

    defaults: {
        email: "",
        password: "",
        updateInterval: 15,
        // Seconds between cheap "did anything change?" probes in the node_helper. This is what
        // makes an edit made in the Bring app appear on the mirror in seconds instead of at the
        // next updateInterval tick. 0 turns the probe off (plain interval polling).
        fastInterval: 10,
        listName: undefined,
        showListName: true,
        activeItemColor: "#EE524F",
        latestItemColor: "#4FABA2",
        showLatestItems: false,
        maxItems: 0,
        maxLatestItems: 0,
        locale: "de-DE",
        useKeyboard: false,
        // side the built-in on-screen keyboard sits on, relative to the suggestion list.
        // "left" (default) or "right"; can also be flipped in the modal itself.
        keyboardPosition: "left",
        // null = derive from `locale` (German gets QWERTZ), or force "qwertz" / "qwerty"
        keyboardLayout: null,
        customTitle: undefined,
        listDropdown: true,
        // "off" = raw list, "on" = sort by section (no headers), "show" = grouped with headers
        useSections: "on",
        // show a count indicator in the title only when the purchase list is truncated (total > maxItems)
        showCount: true,
        // LOCAL: text shown when the purchase list is empty; null = use the EMPTY_LIST translation
        emptyListText: null
    },

    getStyles: function () {
        return [this.file('css/styles.css')];
    },

    // LOCAL: needed so this.translate("EMPTY_LIST") resolves. Keys missing in a
    // language file fall back to en.json.
    getTranslations: function () {
        return {
            en: "translations/en.json",
            de: "translations/de.json",
            es: "translations/es.json",
            fr: "translations/fr.json",
            hu: "translations/hu.json",
            it: "translations/it.json",
            nb: "translations/nb.json",
            nl: "translations/nl.json",
            pl: "translations/pl.json",
            pt: "translations/pt.json",
            ru: "translations/ru.json",
            sv: "translations/sv.json",
            tr: "translations/tr.json"
        };
    },

    start: function () {
        this.currentList = null;
        this.lists = [];
        // in-flight optimistic mutations, keyed by localKeyOf(item)
        this.pendingOps = {};
        // article catalog for the add-item modal's suggestion list
        this.catalogArticles = [];
        this.modalOverlay = null;
        this.modalInput = null;
        this.modalSuggestions = null;
        this.modalBody = null;
        // live keyboard side — seeded from the config, flippable from inside the modal
        this.keyboardPosition = this.config.keyboardPosition === "right" ? "right" : "left";
        // throttles the extra refresh requested while an optimistic change is unconfirmed
        this.lastRefreshRequest = 0;
        this.sendSocketNotification("START_BRING_POLL", this.config);
        this.sendSocketNotification("GET_CATALOG", {locale: this.config.locale});
        // Close the list dropdown on any outside click. Registered ONCE here — attaching this
        // inside getDom() would add a new listener on every re-render (leak).
        document.addEventListener("click", (event) => {
            if (!event.target.matches(".bring-titleBtn")) {
                const dropDown = document.getElementById("bring-dropItems");
                if (dropDown && dropDown.classList.contains("show")) {
                    dropDown.classList.remove("show");
                }
            }
        });
    },

    createDropDown: function (suffix) {
        const drop = document.createElement("div");
        drop.className = "bring-dropdown-title";
        const titleBtn = document.createElement("input");
        titleBtn.setAttribute("type", "button");
        titleBtn.className = "bring-titleBtn bright";
        titleBtn.value = this.config.listName + (suffix || "") + " ▼";  // LOCAL: was \u2BC6
        titleBtn.addEventListener("click", function () {
            document.getElementById("bring-dropItems").classList.toggle("show");
        });
        const dropList = document.createElement("div");
        dropList.id = "bring-dropList";
        const dropItems = document.createElement("div");
        dropItems.id = "bring-dropItems";
        var self = this;
        for (var i = 0; i < this.lists.length; i++) {
            var dropItem = document.createElement("div");
            dropItem.className = "bring-dropItem";
            dropItem.textContent = this.lists[i].name;
            dropItem.addEventListener("click", function () {
                self.config.listName = this.textContent;
                self.sendSocketNotification("START_BRING_POLL", self.config);
            });
            dropItems.appendChild(dropItem);
        }
        dropList.appendChild(dropItems);
        drop.appendChild(titleBtn);
        drop.appendChild(dropList);
        return drop;
    },

    // Build a single item card. `markPurchased` = what a click means for THIS item.
    buildItemEl: function (item, color, markPurchased) {
        const el = document.createElement("div");
        // pending = a mutation for this item is in flight; CSS dims it and blocks the tap
        el.className = "bring-list-item-content" + (item.pending ? " bring-item-pending" : "");
        el.style.backgroundColor = color;
        el.onclick = () => this.itemClicked(item, markPurchased);

        const upperPartContainer = document.createElement("div");
        upperPartContainer.className = "bring-list-item-upper-part-container";
        const imageContainer = document.createElement("div");
        imageContainer.className = "bring-list-item-image-container";
        // an optimistically added free-text item has no image yet — leave the slot empty
        // rather than requesting a URL that does not exist (broken-image icon)
        if (item.imageSrc) {
            const image = document.createElement("img");
            image.src = item.imageSrc;
            imageContainer.appendChild(image);
        }
        upperPartContainer.appendChild(imageContainer);
        el.appendChild(upperPartContainer);

        const itemTextContainer = document.createElement("div");
        itemTextContainer.className = "bring-list-item-text-container";
        const itemName = document.createElement("span");
        itemName.className = "bring-list-item-name";
        itemName.innerText = item.name;
        itemTextContainer.appendChild(itemName);
        const itemSpec = document.createElement("span");
        itemSpec.className = "bring-list-item-specification-label";
        itemSpec.innerText = item.specification;
        itemTextContainer.appendChild(itemSpec);
        el.appendChild(itemTextContainer);

        return el;
    },

    buildAddButton: function () {
        const bringListAdd = document.createElement("div");
        bringListAdd.className = "bring-list-item-add";
        bringListAdd.innerHTML = "+";
        bringListAdd.onclick = () => this.openAddModal();
        return bringListAdd;
    },

    getDom: function () {
        // hide when there is nothing to show.
        // LOCAL: with useKeyboard on we keep rendering even on an empty list, otherwise
        // the add button disappears and the list is unreachable from the mirror.
        if (!this.currentList ||
            ((!this.currentList.purchase || this.currentList.purchase.length === 0) &&
                !this.config.showLatestItems && !this.config.useKeyboard)) {
            return document.createElement("span");
        }

        const container = document.createElement("div");
        container.className = "bring-list-container bring-" + this.data.position;

        // Count indicator — shown once, only when the purchase list is truncated (total > maxItems).
        // Attached to the highest available title (customTitle > list title); standalone otherwise.
        const total = (this.currentList.purchase || []).length;
        const truncated = this.config.maxItems !== 0 && total > this.config.maxItems;
        const showInd = this.config.showCount && truncated;
        const suffix = showInd ? " (" + total + ")" : "";
        let titleTaken = false;

        if (!!this.config.customTitle) {
            const headerElem = document.createElement("header");
            headerElem.className = "module-header";
            headerElem.innerText = this.config.customTitle + suffix;
            container.appendChild(headerElem);
            titleTaken = true;
        }

        if (this.config.showListName && this.currentList && this.currentList.name) {
            const listSuffix = titleTaken ? "" : suffix;
            if (this.config.listDropdown && (!!this.lists && this.lists.length > 1)) {
                const dropTitle = this.createDropDown(listSuffix);
                container.appendChild(dropTitle);
            } else {
                const title = document.createElement("h3");
                title.innerText = this.config.listName + listSuffix;
                container.appendChild(title);
            }
        } else if (!this.config.customTitle && showInd) {
            // no title present but the list is truncated → standalone indicator
            const title = document.createElement("h3");
            title.innerText = "...[" + this.config.maxItems + "/" + total + "]";
            container.appendChild(title);
        }

        // --- Purchase area ---
        this.renderPurchase(container);

        // --- Recently bought area (unchanged behaviour) ---
        if (this.config.showLatestItems && this.currentList && this.currentList.recently) {
            const bringListRecent = document.createElement("div");
            bringListRecent.className = "bring-list";
            let max = this.currentList.recently.length;
            if (this.config.maxLatestItems !== 0 && max > this.config.maxLatestItems) {
                max = this.config.maxLatestItems;
            }
            for (let i = 0; i < max; i++) {
                bringListRecent.appendChild(
                    this.buildItemEl(this.currentList.recently[i], this.config.latestItemColor, false));
            }
            container.appendChild(bringListRecent);
        }

        return container;
    },

    renderPurchase: function (container) {
        const mode = this.config.useSections;
        const limit = (items) => {
            if (this.config.maxItems !== 0 && items.length > this.config.maxItems) {
                return items.slice(0, this.config.maxItems);
            }
            return items;
        };

        let lastList = null;

        if (mode === "show" && this.currentList.sections && this.currentList.sections.length) {
            // grouped: one header + one .bring-list per section, capped over the total
            let remaining = this.config.maxItems === 0 ? Infinity : this.config.maxItems;
            for (const section of this.currentList.sections) {
                if (remaining <= 0) break;
                const header = document.createElement("div");
                header.className = "bring-section-header";
                header.innerText = section.name;
                container.appendChild(header);

                const listEl = document.createElement("div");
                listEl.className = "bring-list";
                for (const item of section.items) {
                    if (remaining <= 0) break;
                    listEl.appendChild(this.buildItemEl(item, this.config.activeItemColor, true));
                    remaining--;
                }
                container.appendChild(listEl);
                lastList = listEl;
            }
        } else {
            // flat: "on" uses the section-sorted order, "off" the raw order
            const source = (mode === "on" && this.currentList.purchaseSorted)
                ? this.currentList.purchaseSorted
                : (this.currentList.purchase || []);
            const items = limit(source);
            const listEl = document.createElement("div");
            listEl.className = "bring-list";
            // LOCAL: placeholder so the empty list reads as empty rather than broken
            if (items.length === 0) {
                const placeholder = document.createElement("div");
                placeholder.className = "bring-empty-placeholder";
                placeholder.innerText = this.config.emptyListText || this.translate("EMPTY_LIST");
                listEl.appendChild(placeholder);
            }
            for (const item of items) {
                listEl.appendChild(this.buildItemEl(item, this.config.activeItemColor, true));
            }
            container.appendChild(listEl);
            lastList = listEl;
        }

        if (this.config.useKeyboard && lastList) {
            lastList.appendChild(this.buildAddButton());
        }
    },

    // --- add-item modal (replaces the MMM-Keyboard round trip) ---------------
    // Lives directly under document.body, NOT inside getDom(): updateDom() replaces the
    // module DOM on every refresh and would otherwise rip the open modal out mid-typing.

    openAddModal: function () {
        if (!this.config.useKeyboard || this.modalOverlay) return;

        const overlay = document.createElement("div");
        overlay.className = "bring-modal-overlay";
        overlay.addEventListener("click", (event) => {
            if (event.target === overlay) this.closeAddModal(); // only a click beside the dialog closes
        });

        const modal = document.createElement("div");
        modal.className = "bring-modal";

        const bar = document.createElement("div");
        bar.className = "bring-modal-bar";

        const closeBtn = document.createElement("button");
        closeBtn.className = "bring-modal-close";
        closeBtn.setAttribute("type", "button");
        closeBtn.innerHTML = "&times;";
        closeBtn.addEventListener("click", () => this.closeAddModal());

        // Flips the keyboard to the other side of the suggestion list. `keyboardPosition`
        // only sets the default — whoever is standing in front of the mirror can move it.
        const flipBtn = document.createElement("button");
        flipBtn.className = "bring-modal-flip";
        flipBtn.setAttribute("type", "button");
        flipBtn.title = this.translate("FLIP_KEYBOARD");
        flipBtn.innerHTML = "&#8646;";
        flipBtn.addEventListener("click", () => this.flipKeyboard());

        bar.appendChild(flipBtn);
        bar.appendChild(closeBtn);
        modal.appendChild(bar);

        const input = document.createElement("input");
        input.className = "bring-modal-input";
        input.setAttribute("type", "text");
        input.setAttribute("autocomplete", "off");
        input.setAttribute("autocorrect", "off");
        input.setAttribute("spellcheck", "false");
        input.placeholder = this.translate("ADD_ITEM");
        input.addEventListener("input", () => this.renderSuggestions(input.value));
        input.addEventListener("keydown", (event) => {
            if (event.key === "Escape") {
                this.closeAddModal();
            } else if (event.key === "Enter") {
                this.submitInput();
            }
        });
        modal.appendChild(input);

        // keyboard and suggestions sit side by side; the side is a CSS row direction, so
        // flipping does not have to rebuild (and thereby reset) either of them
        const body = document.createElement("div");
        body.className = "bring-modal-body bring-kb-" + this.keyboardPosition;

        const keyboard = this.buildKeyboard();

        const suggestions = document.createElement("div");
        suggestions.className = "bring-modal-suggestions";

        body.appendChild(keyboard);
        body.appendChild(suggestions);
        modal.appendChild(body);

        overlay.appendChild(modal);
        document.body.appendChild(overlay);
        this.modalOverlay = overlay;
        this.modalInput = input;
        this.modalSuggestions = suggestions;
        this.modalBody = body;
        this.renderSuggestions(""); // open pre-filled instead of blank
        input.focus();
    },

    // --- on-screen keyboard ---------------------------------------------------
    // A mirror has no hardware keyboard and Electron pops no OS keyboard for a focused
    // input, so the modal brings its own. Keys write straight into the input field.

    buildKeyboard: function () {
        const kb = document.createElement("div");
        kb.className = "bring-modal-keyboard";
        for (const row of BRING_KEY_ROWS[this.keyboardLayoutName()]) {
            const rowEl = document.createElement("div");
            rowEl.className = "bring-key-row";
            for (const ch of row) {
                rowEl.appendChild(this.buildKey(ch, () => this.typeChar(ch)));
            }
            kb.appendChild(rowEl);
        }

        const actions = document.createElement("div");
        actions.className = "bring-key-row";
        actions.appendChild(this.buildKey("\u2423", () => this.typeChar(" "), "bring-key-space"));
        actions.appendChild(this.buildKey("\u232b", () => this.backspace(), "bring-key-wide"));
        actions.appendChild(this.buildKey("\u2713", () => this.submitInput(), "bring-key-wide bring-key-accept"));
        kb.appendChild(actions);
        return kb;
    },

    buildKey: function (label, action, extraClass) {
        const key = document.createElement("button");
        key.className = "bring-key" + (extraClass ? " " + extraClass : "");
        key.setAttribute("type", "button");
        key.textContent = label;
        // a mousedown on the button would blur the input first — keep the caret where it is
        key.addEventListener("mousedown", (event) => event.preventDefault());
        key.addEventListener("click", action);
        return key;
    },

    keyboardLayoutName: function () {
        const forced = this.config.keyboardLayout;
        if (forced === "qwertz" || forced === "qwerty") return forced;
        // German keyboards are QWERTZ and need ä/ö/ü/ß; everything else gets QWERTY
        return String(this.config.locale || "").toLowerCase().indexOf("de") === 0 ? "qwertz" : "qwerty";
    },

    typeChar: function (ch) {
        if (!this.modalInput) return;
        this.modalInput.value += ch;
        this.renderSuggestions(this.modalInput.value);
    },

    backspace: function () {
        if (!this.modalInput) return;
        this.modalInput.value = this.modalInput.value.slice(0, -1);
        this.renderSuggestions(this.modalInput.value);
    },

    flipKeyboard: function () {
        this.keyboardPosition = this.keyboardPosition === "left" ? "right" : "left";
        if (this.modalBody) {
            this.modalBody.className = "bring-modal-body bring-kb-" + this.keyboardPosition;
        }
    },

    // Enter or the ✓ key. An empty field cancels; text that names a catalog article exactly
    // is added as that article (canonical itemId, proper image), anything else as free text.
    submitInput: function () {
        if (!this.modalInput) return;
        const raw = this.modalInput.value.trim();
        if (!raw) {
            this.closeAddModal();
            return;
        }
        const needle = this.normalizeTerm(raw);
        const exact = this.catalogArticles.find((article) => article.norm === needle);
        if (exact) {
            this.addItem(exact);
            return;
        }
        const name = raw.charAt(0).toUpperCase() + raw.substring(1);
        this.addItem({itemId: name, name: name});
    },

    closeAddModal: function () {
        if (!this.modalOverlay) return;
        this.modalOverlay.remove();
        this.modalOverlay = null;
        this.modalInput = null;
        this.modalSuggestions = null;
        this.modalBody = null;
    },

    renderSuggestions: function (term) {
        if (!this.modalSuggestions) return;
        this.modalSuggestions.textContent = "";
        for (const article of this.matchArticles(term)) {
            const row = document.createElement("div");
            row.className = "bring-suggestion-item";
            row.textContent = article.name;
            // the canonical itemId is what the API keys on — never the localized name
            row.addEventListener("click", () => this.addItem(article));
            this.modalSuggestions.appendChild(row);
        }
    },

    // Case- and umlaut-insensitive "contains" match over the catalog: prefix hits
    // first, then infix hits, capped at BRING_MAX_SUGGESTIONS rows.
    matchArticles: function (term) {
        const needle = this.normalizeTerm(term);
        if (!needle) return this.defaultSuggestions();
        const hits = [];
        for (const article of this.catalogArticles) {
            const pos = (article.norm || this.normalizeTerm(article.name)).indexOf(needle);
            if (pos !== -1) hits.push({pos: pos, article: article});
        }
        hits.sort((a, b) => a.pos - b.pos || a.article.name.localeCompare(b.article.name));
        return hits.slice(0, BRING_MAX_SUGGESTIONS).map((hit) => hit.article);
    },

    // An empty field has nothing to filter on, so the modal opens pre-filled: recently
    // bought items first (the likely re-buys), topped up from the head of the catalog.
    // This is what makes the modal usable by touch alone - without it a mirror with no
    // hardware keyboard gets an empty dialog and nothing to tap.
    defaultSuggestions: function () {
        const rows = [];
        const seen = new Set();
        const push = (article) => {
            if (seen.has(article.itemId)) return;
            seen.add(article.itemId);
            rows.push(article);
        };
        for (const item of ((this.currentList && this.currentList.recently) || [])) {
            push(item);
            if (rows.length >= BRING_MAX_SUGGESTIONS) return rows;
        }
        for (const article of this.catalogArticles) {
            push(article);
            if (rows.length >= BRING_MAX_SUGGESTIONS) break;
        }
        return rows;
    },

    normalizeTerm: function (value) {
        return String(value || "").toLowerCase().trim() // a field holding only blanks counts as empty
            .replace(/\u00e4/g, "a").replace(/\u00f6/g, "o").replace(/\u00fc/g, "u").replace(/\u00df/g, "ss")
            .normalize("NFD").replace(/[\u0300-\u036f]/g, "") // strip remaining diacritics (e/è/é ...)
            // The German transliterations, collapsed the same way the umlauts above are, so
            // "Müsli" and "Muesli" meet at "musli". Applied to catalog name and search term
            // alike, so the two sides always agree; a few extra infix hits ("Quelle" -> "qulle")
            // are a fair price for the article being findable at all.
            .replace(/ae/g, "a").replace(/oe/g, "o").replace(/ue/g, "u")
            // "ss" -> "s" AFTER the ß expansion, so all three spellings of an article meet in the
            // middle: "Soße", "Sosse" and "Sose" all normalize to "sose". Without this the ß rule
            // is one-way and a keyboard without ß never finds the article.
            .replace(/ss/g, "s");
    },

    // A brand-new item uses the same backend call as a click on a "recently" card:
    // markPurchased: false = TO_PURCHASE = "put it on the buy list".
    // `article` is {itemId, name, sectionId?, imageSrc?} — a catalog entry, a "recently"
    // item or, for free text, just the typed name.
    addItem: function (article) {
        this.closeAddModal();

        // Optimistic UI: the card appears at once. Without this the item shows up only after
        // mutate + poll have both come back, which on the mirror reads as "nothing happened".
        if (this.currentList && !this.pendingOps[article.itemId]) {
            const known = this.catalogArticles.find((cat) => cat.itemId === article.itemId);
            const item = {
                itemId: article.itemId,
                uuid: null, // assigned by the server; the confirming payload brings the real one
                name: article.name || article.itemId,
                specification: "",
                imageSrc: article.imageSrc || (known && known.imageSrc) || null,
                sectionId: article.sectionId || (known && known.sectionId) || null,
                pending: true
            };
            const rec = this.newPendingOp(item, false);
            // a re-buy picked from "recently" is already in the model — move it rather than
            // adding a second copy of the same article
            const moved = this.detachItemLocally(item.itemId, rec) || item;
            moved.pending = true;
            this.attachItemLocally(moved, false, rec);
            rec.item = moved;
            this.pendingOps[item.itemId] = rec;
            this.updateDom(0);
        }

        this.sendSocketNotification("BRING_MUTATE", {itemId: article.itemId, spec: "", markPurchased: false});
    },

    socketNotificationReceived: function (notification, payload) {
        if (notification === "LIST_DATA") {
            const hadPending = Object.keys(this.pendingOps).length > 0;
            this.currentList = payload.currentList;
            this.lists = payload.lists;
            if (!this.config.listName && this.currentList) {
                this.config.listName = this.currentList.name;
            }
            // A payload that already contains the change settles it; one that does not is
            // simply stale (the API is eventually consistent) and must not undo what the user
            // just did on screen — reapplyPending() puts the optimistic state back and asks
            // for another refresh.
            if (this.reapplyPending()) this.requestRefresh();
            // no fade when this payload just confirms what the user already sees
            this.updateDom(hadPending ? 0 : 1000);
        } else if (notification === "CATALOG_DATA") {
            // normalize once here — matchArticles() runs on every keystroke
            // sectionId/imageSrc are kept, not dropped: they are what lets an optimistically
            // added card paint its real image and land in the right section straight away
            this.catalogArticles = ((payload && payload.articles) || []).map((article) => ({
                itemId: article.itemId,
                name: article.name,
                sectionId: article.sectionId,
                imageSrc: article.imageSrc,
                norm: this.normalizeTerm(article.name)
            }));
        } else if (notification === "MUTATE_FAILED") {
            const failed = payload && payload.item;
            if (!failed) return;
            const rec = this.clearPending(failed.itemId);
            if (!rec) return; // not ours (another module instance, or already settled by a poll)
            this.rollbackLocally(rec);
            this.updateDom(0);
        }
    },

    notificationReceived: function (notification) {
        if (notification === "HIDE_SHIPPING") {
            this.hide(1000, {lockString: "LOCKEDBYMODULE"});
        } else if (notification === "SHOW_SHIPPING") {
            this.show(1000, {lockString: "LOCKEDBYMODULE"});
        }
    },

    // markPurchased: true  = item is on the buy-list, a click marks it bought (TO_RECENTLY)
    //                false = item is in "recently", a click puts it back on the list (TO_PURCHASE)
    itemClicked: function (item, markPurchased) {
        if (item.pending) return; // CSS already swallows the tap; guard against a stray call

        // Optimistic UI: move the item locally and repaint NOW. The backend still needs
        // two roundtrips (mutate + poll) before LIST_DATA confirms it.
        if (this.currentList) {
            const rec = this.newPendingOp(item, markPurchased);
            const moved = this.detachItemLocally(item.itemId, rec) || item;
            moved.pending = true;
            this.attachItemLocally(moved, markPurchased, rec);
            rec.item = moved;
            this.pendingOps[item.itemId] = rec;
            this.updateDom(0);
        }

        this.sendSocketNotification("BRING_MUTATE", {
            itemId: item.itemId,
            spec: item.specification || "",
            uuid: item.uuid,
            markPurchased: markPurchased
        });
    },

    // --- optimistic-UI bookkeeping -------------------------------------------

    // itemId — not uuid — is the identity used throughout the optimistic bookkeeping: it is
    // the key the API itself mutates on, it exists before the server has assigned a uuid to a
    // freshly added item, and it survives the uuid change Bring performs when an item moves
    // between "recently" and the buy list. One pending op per article at a time.
    newPendingOp: function (item, markPurchased) {
        const rec = {
            itemId: item.itemId,
            markPurchased: markPurchased,
            removed: [],
            added: [],
            item: item,
            attempts: 0,
            timer: null
        };
        // Safety net: an op that is never confirmed (lost payload, article renamed server-side)
        // must not leave its card dimmed and untappable forever.
        rec.timer = setTimeout(() => {
            if (this.clearPending(rec.itemId)) this.updateDom(0);
        }, BRING_PENDING_TIMEOUT);
        return rec;
    },

    // Does the freshly received list already reflect this pending change?
    serverAgrees: function (rec) {
        const onList = ((this.currentList && this.currentList.purchase) || [])
            .some((it) => it.itemId === rec.itemId);
        return rec.markPurchased ? !onList : onList;
    },

    // Re-apply every optimistic change the new payload does not show yet, and report whether
    // any is still outstanding. Returns true when another refresh is worth asking for.
    reapplyPending: function () {
        let outstanding = false;
        for (const key of Object.keys(this.pendingOps)) {
            const rec = this.pendingOps[key];
            if (this.serverAgrees(rec)) {
                this.clearPending(key); // confirmed — the payload's own item takes over
                continue;
            }
            if (++rec.attempts > BRING_PENDING_MAX_REAPPLY) {
                this.clearPending(key); // give up arguing with the server and show its truth
                continue;
            }
            // the previous recordings point into the discarded model — start fresh on this one
            rec.removed = [];
            rec.added = [];
            const moved = this.detachItemLocally(rec.itemId, rec) || rec.item;
            moved.pending = true;
            this.attachItemLocally(moved, rec.markPurchased, rec);
            rec.item = moved;
            outstanding = true;
        }
        return outstanding;
    },

    // Ask the backend for an extra poll while a change is still unconfirmed. Throttled, and
    // bounded by BRING_PENDING_MAX_REAPPLY, so a permanently disagreeing server cannot loop.
    requestRefresh: function () {
        const now = Date.now();
        if (now - this.lastRefreshRequest < BRING_REFRESH_MIN_GAP) return;
        this.lastRefreshRequest = now;
        setTimeout(() => this.sendSocketNotification("REFRESH_NOW"), BRING_REFRESH_DELAY);
    },

    // Pull the item out of every local collection, recording where it sat so a failed
    // mutation can be undone without waiting for the next poll.
    detachItemLocally: function (itemId, rec) {
        const cur = this.currentList;
        let found = null;
        const pull = (arr) => {
            if (!Array.isArray(arr)) return null;
            const idx = arr.findIndex((it) => it.itemId === itemId);
            if (idx === -1) return null;
            const value = arr[idx];
            arr.splice(idx, 1);
            rec.removed.push({arr: arr, idx: idx, value: value});
            if (!found) found = value;
            return value;
        };

        pull(cur.purchase);
        pull(cur.purchaseSorted);
        pull(cur.recently);

        const sections = cur.sections || [];
        for (let i = sections.length - 1; i >= 0; i--) {
            if (!pull(sections[i].items)) continue;
            if (sections[i].items.length === 0) {
                // drop the emptied section so its header does not linger behind
                const section = sections[i];
                sections.splice(i, 1);
                rec.removed.push({arr: sections, idx: i, value: section});
            }
        }
        return found;
    },

    // Re-hang the item where the click implies it belongs.
    attachItemLocally: function (item, markPurchased, rec) {
        const cur = this.currentList;
        const add = (arr, value, atFront) => {
            if (!Array.isArray(arr)) return;
            if (atFront) arr.unshift(value); else arr.push(value);
            rec.added.push({arr: arr, value: value});
        };

        if (markPurchased) {
            add(cur.recently, item, true); // bought -> head of "recently"
            return;
        }

        // back on the buy list: keep it visible in all three render modes
        add(cur.purchase, item, false);
        add(cur.purchaseSorted, item, false);
        if (Array.isArray(cur.sections)) {
            let section = cur.sections.find((s) => s.sectionId === item.sectionId);
            if (!section) {
                // an optimistically added item may have no catalog section at all
                const label = item.sectionId || this.translate("OWN_ITEMS");
                section = {sectionId: item.sectionId, name: label, items: []};
                cur.sections.push(section);
                rec.added.push({arr: cur.sections, value: section});
            }
            add(section.items, item, false);
        }
    },

    // Undo a recorded optimistic move (newest change first).
    rollbackLocally: function (rec) {
        for (let i = rec.added.length - 1; i >= 0; i--) {
            const entry = rec.added[i];
            const idx = entry.arr.indexOf(entry.value);
            if (idx !== -1) entry.arr.splice(idx, 1);
        }
        for (let i = rec.removed.length - 1; i >= 0; i--) {
            const entry = rec.removed[i];
            entry.arr.splice(Math.min(entry.idx, entry.arr.length), 0, entry.value);
        }
        if (rec.item) delete rec.item.pending;
    },

    // Settle one pending op: item keeps its optimistic place, only the mark goes.
    clearPending: function (key) {
        const rec = this.pendingOps[key];
        if (!rec) return null;
        if (rec.timer) clearTimeout(rec.timer);
        delete this.pendingOps[key];
        if (rec.item) delete rec.item.pending;
        return rec;
    }

});
