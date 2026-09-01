# MMM-Bring

A module for [MagicMirror²](https://github.com/MagicMirrorOrg/MagicMirror) that displays your
[Bring!](https://www.getbring.com) shopping list — optionally **grouped by category and sorted exactly like the
Bring! app** (section order, hidden sections and language are taken from your list settings).

### The three `useSections` modes

| `"show"` — grouped with category headers | `"on"` — sorted into category order, no headers | `"off"` — raw list order |
|:---:|:---:|:---:|
| ![useSections: show](/img/readme/mmm-bring-2026-sections.png) | ![useSections: on](/img/readme/mmm-bring-2026-listtitle.png) | ![useSections: off](/img/readme/mmm-bring-2026.png) |
| Items grouped into Bring! sections with a header per category, exactly like the app. | Items sorted into the app's category order as one continuous list — no headers, no extra breaks. | The plain list in the raw order the API returns it. |

This is a fork of the original [werthdavid/MMM-Bring](https://github.com/werthdavid/MMM-Bring), modernised for
current MagicMirror / Node versions.

## What's new in 2.0.0
* **App-identical categories** — items are grouped into the same sections the Bring! app uses, ordered by your
  list's own `listSectionOrder`, honouring hidden sections; items with no category go into an *own items* section
  whose label is localized per `locale`.
* **Zero runtime dependencies** — `axios` and `data-store` removed; uses native `fetch` (Node ≥ 18).
* **Backend-driven polling** — the node helper owns the refresh cycle and caches the last good state, so a browser
  reload shows data instantly and a transient network error never blanks the list.
* **Modern auth** — access token is refreshed via `refresh_token`, with a password re-login only as fallback.

The full list of changes (including bug fixes and the security/QA pass) is in [CHANGELOG.md](CHANGELOG.md).

> **Local build.** This copy is rkorell's 2.1.0 plus the local modifications marked `LOCAL:`
> in the source and documented under [Local modifications](#local-modifications). Everything else is
> unchanged upstream.

## Features
* Category grouping / sorting (`useSections`)
* Touch support: mark bought and add items with instant (optimistic) feedback, through a built-in
  modal with its own on-screen keyboard and catalog suggestions — no MMM-Keyboard required
  (local modification)
* Near-live updates: changes made in the Bring app show up within seconds (`fastInterval`, local modification)
* Locale support
* Auto-layout
* Stays usable on an empty list (local modification)

## Installing
```bash
cd ~/MagicMirror/modules
git clone https://github.com/rkorell/MMM-Bring.git
```
No `npm install` needed — the module has **zero runtime dependencies**. Just add the module block to your
`config.js` (see [Configuration](#configuration)).

## Updating
```bash
cd ~/MagicMirror/modules/MMM-Bring
git pull
```

## Migrating from the original module
If you already run David Werth's original `MMM-Bring` and want to switch to this fork, the simplest way is to
replace the folder — your `config.js` entry stays the same:
```bash
cd ~/MagicMirror/modules
rm -rf MMM-Bring
git clone https://github.com/rkorell/MMM-Bring.git
```
Alternatively, if you are comfortable with git, just repoint the remote (the fork shares the original's history,
so this fast-forwards):
```bash
cd ~/MagicMirror/modules/MMM-Bring
git remote set-url origin https://github.com/rkorell/MMM-Bring.git
git pull
```
The first refresh logs in again automatically (the local token cache is rebuilt).

## Configuration
```json5
{
    module: "MMM-Bring",
    position: "top_right",
    config: {
        email: "USER@EXAMPLE.COM",
        password: "SECRET",
        updateInterval: 15,       // minutes (full reload)
        fastInterval: 10,         // local: seconds between change probes, 0 = off
        listName: "Home",         // optional; default = your default list
        showListName: true,
        showCount: true,          // show a count when the list is longer than maxItems
        useSections: "on",        // "off" | "on" | "show"
        activeItemColor: "#EE524F",
        latestItemColor: "#4FABA2",
        showLatestItems: false,
        maxItems: 0,
        maxLatestItems: 0,
        locale: "de-DE",
        useKeyboard: false,
        keyboardPosition: "left", // local: on-screen keyboard side, "left" | "right"
        keyboardLayout: null,     // local: null = derive from locale, or "qwertz" | "qwerty"
        customTitle: "My shopping list", // optional
        listDropdown: true,
        emptyListText: null      // local: overrides the EMPTY_LIST translation
    }
}
```

| Option            | Description |
|-------------------|-------------|
| `email`           | *Required.* Bring! account email. |
| `password`        | *Required.* Bring! account password. |
| `updateInterval`  | How often the whole list model is rebuilt (items, sections, section order, list names). **Type:** `number` (minutes) **Default:** `15` |
| `fastInterval`    | *Local modification.* How often the node helper asks the API whether anything changed. The probe is a single request against the bare list endpoint (~100 ms), so a change made in the Bring app reaches the mirror within roughly this many seconds instead of waiting for the next `updateInterval` tick. A change triggers a full reload immediately; an unchanged list costs nothing more. `0` turns the probe off and leaves plain interval polling. Values below `3` are clamped to `3`. **Type:** `number` (seconds) **Default:** `10` |
| `listName`        | Name of the list to display. **Type:** `string` **Default:** your default list |
| `showListName`    | Show the list name as title. **Type:** `boolean` **Default:** `true` |
| `showCount`       | When the purchase list is longer than `maxItems`, show a count. Appended to the title as ` (total)` (e.g. `Home (11)`); if there is no title (`showListName: false` and no `customTitle`) it is shown alone as `...[maxItems/total]` (e.g. `...[8/11]`). Never shown when `maxItems: 0`. **Type:** `boolean` **Default:** `true` |
| `useSections`     | Category handling. **`"off"`** = flat list in raw order. **`"on"`** = items *sorted* into the app's section order as one continuous list, **without** headers. **`"show"`** = additionally render the category name as a header. **Type:** `string` **Default:** `"on"` |
| `activeItemColor` | Colour for items to buy. **Type:** `string` **Default:** `#EE524F` <img src="img/swatch-ee524f.svg" width="13" height="13" alt="#EE524F"> |
| `latestItemColor` | Colour for recently bought items. **Type:** `string` **Default:** `#4FABA2` <img src="img/swatch-4faba2.svg" width="13" height="13" alt="#4FABA2"> |
| `showLatestItems` | Show recently bought items. **Type:** `boolean` **Default:** `false` |
| `maxItems`        | Max items to display. **Type:** `number` **Default:** `0` (all) |
| `maxLatestItems`  | Max recent items to display. **Type:** `number` **Default:** `0` (all) |
| `locale`          | Fallback language if the list has no `listArticleLanguage`. **Type:** `string` **Default:** `de-DE` |
| `useKeyboard`     | *Local modification.* Show the `+` tile and open the module's own add-item modal on tap — text field, **built-in on-screen keyboard** and catalog suggestion list. MMM-Keyboard is not needed any more; `false` hides both the `+` and the modal. **Type:** `boolean` **Default:** `false` |
| `keyboardPosition`| *Local modification.* Which side of the suggestion list the on-screen keyboard sits on. Only the starting side — the `⇆` button in the modal moves it to the other one at any time. On screens narrower than 900 px the keyboard always sits below the suggestions. **Type:** `string` (`"left"` \| `"right"`) **Default:** `"left"` |
| `keyboardLayout`  | *Local modification.* Key layout of the on-screen keyboard. `null` derives it from `locale`: a `de-*` locale gets QWERTZ (incl. `ä ö ü ß`), everything else QWERTY. **Type:** `string` (`"qwertz"` \| `"qwerty"`) **Default:** `null` |
| `customTitle`     | Show this text as the module title (above the list name). When set, the `showCount` count is appended here instead of to the list name. **Type:** `string` **Default:** `undefined` |
| `listDropdown`    | With more than one list, show a dropdown selector. **Type:** `boolean` **Default:** `true` |
| `emptyListText`   | *Local modification.* Text shown in place of the list when it holds no items. **Type:** `string` **Default:** `null` (use the `EMPTY_LIST` translation for the active MagicMirror language) |

### Valid locales
`de-AT`, `de-CH`, `de-DE`, `es-ES`, `en-GB`, `en-US`, `en-CA`, `en-AU`, `fr-CH`, `fr-FR`, `it-CH`, `it-IT`,
`pt-BR`, `nl-NL`, `hu-HU`, `nb-NO`, `pl-PL`, `ru-RU`, `sv-SE`, `tr-TR`

## Notes
* **Localization.** Category names and item names are shown in your list's language (`listArticleLanguage` from
  the Bring! app, `locale` as fallback) — the module fetches the matching `catalog.<locale>.json` and
  `articles.<locale>.json`. The *own items* fallback section is not part of that catalog; its label comes from
  the module's own `translations/` files, selected by your `locale` setting.
* **Unofficial API.** Bring! provides no public API; this module uses the same internal endpoints as the app. They
  may change without notice.
* **Font.** The item name uses *Museo Sans 500* by Jos Buivenga / [exljbris](https://www.exljbris.com/museosans.html)
  (free weight; attribution as required by its licence). The specification label uses *Roboto Condensed* (the
  MagicMirror default font).

## Local modifications

Changes on top of upstream 2.1.0; 1–3 are carried over from the earlier
[soldatino13](https://github.com/soldatino13/MMM-Bring) fork and marked with a `LOCAL:` comment
in the source, so an upstream `git pull` shows exactly where the conflicts are.

**1. The module no longer hides itself on an empty list.** Upstream returns an empty `<span>` from
`getDom()` when the purchase list is empty and `showLatestItems` is off — which also removes the `+`
button, leaving no way back into the list from a touch mirror. The guard now additionally checks
`useKeyboard`: with the keyboard enabled the module keeps rendering, and the `+` button (appended to
the last rendered `.bring-list` in `renderPurchase()`) stays reachable.

**2. Placeholder text for the empty list**, so it reads as empty rather than broken. Rendered as
`.bring-empty-placeholder` inside the list container. The text comes from `emptyListText` if set,
otherwise from the `EMPTY_LIST` translation key. The frontend now declares `getTranslations()` —
upstream reads `translations/` only server-side in `BringClient.js` for `OWN_ITEMS`, so
`this.translate()` had nothing to resolve against. `EMPTY_LIST` is filled in for `de` (`Liste leer`)
and `en` (`List empty`) — deliberately terse, since it shares its row with the `+` tile; other
languages fall back to `en.json` until translated.

**3. Dropdown arrow `⯆` (U+2BC6) → `▼` (U+25BC)** in `createDropDown()`, which renders reliably in
the mirror's font.

**4. Optimistic UI on item taps and on adding.** A tap used to send `BRING_MUTATE` and then wait for two
network roundtrips (`client.mutate()` + the confirming poll) before anything moved on screen. The
frontend now changes its local model immediately — moving the item out of the buy list, over into
*recently* or back onto it, and inserting a freshly added article as a complete card — marks it
`pending` and repaints with `updateDom(0)`. Pending cards are dimmed and `pointer-events: none`
(`.bring-item-pending`), so a double tap is ignored. If the mutation fails, the backend answers with a
`MUTATE_FAILED` socket notification carrying the original item and the frontend rolls its local model
back.

The Bring! API is *eventually consistent*: the poll fired right after a mutation regularly still returns
the pre-mutation list. Taking that payload at face value would bounce the change back on screen and
leave it wrong until the next interval — which is exactly what "the app already shows it, the mirror
does not" looks like. So an arriving `LIST_DATA` is reconciled rather than trusted blindly
(`reapplyPending()`): a payload that already contains the change settles it, one that does not gets the
optimistic state re-applied while the frontend asks for another refresh (`REFRESH_NOW`, throttled).
The backend additionally fires one confirming poll 4 s after every mutation. After four fruitless
attempts — or 15 s, whichever comes first — the server's version wins, so nothing can stay stuck.
All optimistic bookkeeping is keyed by `itemId`, not `uuid`: it exists before the server has assigned
one and survives the `uuid` change Bring! performs when an item moves between the two lists.

**5. Built-in add-item modal with its own keyboard** (`useKeyboard: true`), replacing the `KEYBOARD` /
`KEYBOARD_INPUT` notification pair — MMM-Keyboard is no longer needed and its handlers are gone.
Tapping `+` appends a `.bring-modal-overlay` to `document.body` (not to `getDom()`, which `updateDom()`
would tear down mid-typing) holding an autofocused text field, an **on-screen keyboard**, a suggestion
list and a close button.

The keyboard is part of the module because a mirror has no hardware keyboard and Electron pops no OS
keyboard for a focused input — the field alone was unusable. Layout follows `keyboardLayout`, or the
`locale` when that is `null` (QWERTZ with `ä ö ü ß` for German, QWERTY otherwise), plus a digit row and
an action row with space, `⌫` and `✓`. Keys write straight into the input and re-filter the suggestions
on every press; `mousedown` is suppressed on them so the caret never leaves the field. It sits beside
the suggestion list on the side given by `keyboardPosition` (`"left"` by default) — the switch is a CSS
`flex-direction`, so the `⇆` button in the modal can flip it mid-typing without rebuilding anything.
Below 900 px of width both stack vertically instead.

Typing filters the
Bring! article catalog case-insensitively and umlaut-tolerantly (ä→a, ö→o, ü→u, ß→ss→s, plus diacritic
stripping), prefix matches first, at most 8 rows. The `ß` rule collapses to a single `s` on *both* sides,
so `Soße`, `Sosse` and `Sose` all find the same article — a keyboard without `ß` is not a dead end.
With an empty field the dialog is not blank: it pre-fills with the recently bought items (the likely
re-buys) topped up from the head of the catalog, so it can be driven by touch alone without any
keyboard at all. Tapping a suggestion adds that article by its canonical `itemId`; `✓` or Enter adds the
typed text — as the catalog article when the text names one exactly, as a custom article (first letter
upper-cased) otherwise; Enter on an empty field, `×`, `Esc` or a tap beside the dialog closes it.
The catalog comes from the `GET_CATALOG` / `CATALOG_DATA` socket pair, served by
`BringClient.getCatalogArticles()` — the public locale files the module already fetches for grouping,
so no extra requests and no new dependencies. Each catalog entry carries its `sectionId` and `imageSrc`
along, which is what lets an added item appear as a finished card instead of a placeholder.

**6. Two-tier polling (`fastInterval`).** Optimistic UI only covers taps made *on the mirror*.
Anything done in the phone app still had to wait for the next `updateInterval` tick — a full minute or
more of the mirror showing a list the app had already moved on from. A full refresh is too expensive to
run on a short interval (`getListModel()` is three API calls plus the catalog join), so the helper now
polls in two tiers: a probe every `fastInterval` seconds reads only the bare list endpoint (one request,
~100 ms) and reduces it to a signature over `uuid + itemId + specification` of both lists
(`BringClient.listSignature()`); a changed signature triggers the full poll at once, an unchanged one
costs nothing further. The `updateInterval` poll stays as it was and remains the safety net — it always
sends `LIST_DATA`, so the display re-syncs even if the frontend's local model has drifted, and it is
what picks up section reorders and renames, which the item signature does not see. `poll()` seeds the
signature from the payload it just fetched, so a full poll never makes the next probe fire again.

`.bring-empty-placeholder` has no CSS rule of its own and inherits the surrounding list styling; add
one in `css/styles.css` if it should stand out.

## Credits
* Original module: **David Werth** — <https://github.com/werthdavid/MMM-Bring>
* Fork & 2.0.0 rewrite: **Dr. Ralf Korell** — <https://github.com/rkorell/MMM-Bring>
* API interaction inspired by [miaucl/bring-api](https://github.com/miaucl/bring-api) (Python) as a reference for a current, state-of-the-art Bring! implementation.

## License
[MIT](LICENSE) — see the [LICENSE](LICENSE) file for the full text. The bundled font ("Museo Sans" by Jos Buivenga / exljbris) is covered by a separate free-font licence; see the [NOTICE](NOTICE) file for the required attribution.
