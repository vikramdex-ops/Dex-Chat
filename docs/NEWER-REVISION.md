# A newer revision in this folder (feature C2)

A share-path card for a drawing or document whose name carries a revision (`ISO-1001 Rev B.pdf`) checks the file's
own folder on the reader's PC. If the same file is there at a higher revision, of the same type, the card's third
line reads **Rev C is in this folder** · `ISO-1001 Rev C.pdf` (in place of the server line), and **Open Rev C** joins
the card's buttons after **Open**. The card keeps its reserved size, so the conversation never moves; to make room,
Open folder and Discuss show as icons (their names stay on hover and for screen readers). Open still opens the file
the message named, and the line names the file it found so the reader can judge.

It also runs when the card's own file is gone ("Not found from this PC", for example moved to a superseded folder)
and its folder can still be reached.

## What counts as a revision

A revision token after a space, dot, underscore or dash, as the last one in the name:

| Written | Read as |
|---|---|
| `Rev B`, `Rev.C`, `_RevC`, `-REV-0`, `rev aa` | B, C, 0, AA |
| `Revision 2` | 2 |
| `_R2`, `-R12` | 2, 12 (`R` with digits only) |

Not a revision:
- a bare letter (`PUMP-A.pdf`);
- `R` followed by letters;
- words such as `Review` or `Revised`;
- a name with no file type.

The rest of the name is compared ignoring case and the kind of separator, so `ISO-1001 Rev B.pdf` and
`iso_1001_RevC.PDF` are the same file. `ISO-1001 Rev C markup.pdf` is a different one.

## Order

Letters in order (A < B < … < Z < AA), then numbers (0 < 1 < 2 < 10). This follows the usual sequence: A, B, C
before issue and 0, 1, 2 after. If the office numbers revisions another way, this is the rule to change
(`revRank` in `packages/core/src/sharepaths.ts`).

## How it works

- **On the reader's PC only.** The hub never reads paths. When the card comes into view and the file (or its
  folder) can be reached, the app lists that one folder:
  - through whichever form of the path works on this PC (UNC, then this PC's drive letter);
  - names only, at most 2000, within 3 seconds; otherwise nothing is shown;
  - at most once a minute per folder, however many cards point into it.
- **Code:**
  - `revisionOf` and `newerRevision` in `packages/core/src/sharepaths.ts`;
  - `Drives.list` (`drives:list`, `window.dex.listFolder`) in the desktop's main process;
  - `useNewerRevision` in `renderer/chat/sharepaths.ts`;
  - the line in `PathSlot` (`renderer/chat/linkcards.tsx`).
- **Tests:** `packages/core/test/revisions.test.ts` and `apps/desktop/test/drives.test.ts`; in the app,
  `apps/desktop/e2e/newerrev.mts` (the drives test hook's `files` says what a folder lists).

## Not covered

- Other folders: a `Superseded` subfolder, or a parallel issue folder.
- Revision blocks inside the drawing.
- Notices when a new revision appears.
- The web and phone apps: they cannot read the share.
