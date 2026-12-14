# Readeck2Zotero

[![Zotero](https://img.shields.io/badge/Zotero-10.0.10-red)](#compatibility)
[![Readeck](https://img.shields.io/badge/Readeck-0.23.6-blue)](#compatibility)
[![Release](https://img.shields.io/github/v/release/core-hn/readeck2zotero?display_name=tag)](../../releases)
[![License](https://img.shields.io/github/license/core-hn/Readeck2Zotero)](./LICENSE)

Import highlights and annotations from **Readeck** into **Zotero**.

## Features

- Import annotations from Readeck directly from a Zotero item
- Import the bookmark's reading note (Readeck ≥ 0.23) at the top of the Zotero note
- **Scan your whole library** for items that match a Readeck bookmark, and import or update their annotations in one go
- Re-importing **updates the existing note** instead of creating a new one, and keeps what you wrote in it
- **Add labels to Readeck bookmarks** from the scan window, to flag priority readings
- **Find bookmarks missing from Zotero**, starting with your favorites
- Simple setup with:
  - Readeck server URL
  - Readeck API token
- Easy access from Zotero menus:
  - **Right-click an item → Import annotations from Readeck**
  - **Tools → Scanner la bibliothèque avec Readeck…**
  - **Tools → Configure Readeck**

## Compatibility

Tested with:

- **Zotero 10.0.10**
- **Readeck 0.23.6**

## Installation

This plugin is distributed as an `.xpi` file.

1. Download the latest `.xpi` from the [Releases](../../releases) page.
2. Open Zotero.
3. Install the plugin using one of these methods:
   - drag and drop the `.xpi` file into the Zotero plugins window
   - or go to **Tools → Plugins**, click the gear icon, and choose **Install Add-on From File**
4. Restart Zotero if prompted.

> If your browser tries to open the `.xpi` instead of downloading it, save it manually to your computer first.

## Configuration

After installation:

1. Open **Tools → Configure Readeck**
2. Enter:
   - your **Readeck server URL**
   - your **API token**

Save the configuration.

## Usage

To import annotations from Readeck into a Zotero reference:

1. Select the target item in Zotero
2. Right-click it
3. Click **Import annotations from Readeck**

The plugin will fetch the available highlights and annotations from your Readeck server and import them into Zotero.
If the item already has a note for this bookmark, that note is updated.

### Scanning the library

1. Open **Tools → Scanner la bibliothèque avec Readeck…**, or click the Readeck toolbar button with no item selected
2. Choose what to scan: a whole library, the current collection, or the selected items
3. Click **Scanner**, review the results, then click **Importer**

Nothing is written to Zotero before you click **Importer**, and **Annuler le dernier import** undoes the last batch while the window is open.

To prioritize readings, tick rows in any tab, type a label in the field above the list (existing Readeck labels are suggested as you type) and apply it to the ticked bookmarks of that tab. Labels are written **to Readeck**, immediately and independently of the import; the last one can be undone. Your API token must be allowed to write bookmarks.

Each row shows the bookmark's status in Readeck: unread, in progress (with the percentage), read, favorite, archived. Read status comes from the reading progress recorded by Readeck.

The **Recommandations** tab lists Readeck bookmarks that are in none of your Zotero libraries. Each row shows how many annotations the bookmark has. The tab shows favorites by default, and can be filtered by reading status, archive status, annotations, label or text. The plugin does not create items: open the page, save it with the Zotero Connector, then scan again to import its annotations.

Items are matched in this order: the `readeck:` identifier in *Extra*, the URL, the DOI, then the title. Matches that need a human eye (similar titles, several candidates) are shown but not ticked.

### How a note is updated

- Annotations missing from the note are inserted at their place in the article. Your own remarks are kept.
- A comment or reading note that Readeck has *extended* is completed.
- A passage that differs between Zotero and Readeck is only replaced if you agree to it.
- Annotations deleted in Readeck stay in the Zotero note. An annotation you delete from the Zotero note is offered again at the next scan.
- If an item has several notes for the same bookmark, the most complete one is updated and the others are left alone.

## Menu entries

- **Tools → Scanner la bibliothèque avec Readeck…**
- **Tools → Configure Readeck**
- **Right-click item → Import annotations from Readeck**
- **Toolbar button**: imports annotations for the selected item, or opens the scan window when nothing is selected

## Project status

Readeck2Zotero is a small utility plugin focused on one task: moving reading annotations from Readeck into Zotero as simply as possible.

Issues and feedback are welcome through GitHub Issues.

## Development

This repository contains the source code of the plugin.

To use the plugin in Zotero, download the packaged `.xpi` file from the [Releases](../../releases) page.

## Author

**Axelle Abbadie**  
GitHub: [@core-hn](https://github.com/core-hn)  
Email: axelle.abbadie@univ-montp3.fr

## Credits and license

Developed by Axelle Abbadie, with **Claude Sonnet 4.6**.

The scan window is inspired by the review-before-apply approach of [StorScan](https://github.com/brian-j-griffith/StorScan) by Brian J. Griffith; no code was reused.

This project is open source.

Distributed under the **GPL-3.0** license. See [`LICENSE`](./LICENSE) for more information.
